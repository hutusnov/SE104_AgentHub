import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/prisma.js';
import { AppError, BusinessRuleViolationError, NotFoundError, ValidationError } from '../../middleware/error.middleware.js';
import type { OrderInput, ReceiptInput } from './fulfillment.schema.js';
import { calculateExportPrice, currentExportRatio, getEffectivePrice } from '../commercial/catalog/pricing.service.js';

type Tx = Prisma.TransactionClient;
const MAX_DB_INT = 2_147_483_647;
const orderDetails = {
  items: { include: { sku: { include: { product: true } } } },
  dealer: { include: { tier: true } },
  warehouse: true,
  shipments: true,
  reservations: true,
};

const code = (prefix: string) => `${prefix}-${Date.now()}-${randomBytes(4).toString('hex').toUpperCase()}`;

async function readQD3ExportPriceConfig(tx: Tx) {
  await tx.$queryRaw`SELECT "id" FROM "BusinessRule" WHERE "code" = 'QD3' FOR SHARE`;
  const rule = await tx.businessRule.findUnique({ where: { code: 'QD3' } });
  if (!rule) return { exportPriceRatio: 1.02 };
  let config: unknown;
  try {
    config = JSON.parse(rule.value);
  } catch {
    throw new ValidationError('Cấu hình QĐ3 không phải JSON hợp lệ');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new ValidationError('Cấu hình QĐ3 không hợp lệ');
  const values = Object.fromEntries(Object.entries(config));
  const exportPriceRatio = values.exportPriceRatio ?? 1.02;
  if (typeof exportPriceRatio !== 'number' || !Number.isFinite(exportPriceRatio) || exportPriceRatio <= 0) {
    throw new ValidationError('Cấu hình tỷ lệ giá xuất QĐ3 không hợp lệ');
  }
  return { exportPriceRatio };
}

async function lockInventory(tx: Tx, warehouseId: string, skuId: string) {
  await tx.inventory.upsert({
    where: { warehouseId_skuId: { warehouseId, skuId } },
    update: {},
    create: { warehouseId, skuId, onHand: 0, reserved: 0 },
  });
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Inventory"
    WHERE "warehouseId" = ${warehouseId} AND "skuId" = ${skuId}
    FOR UPDATE
  `;
  if (!rows.length) throw new Error('Inventory row disappeared while acquiring lock');
  return tx.inventory.findUniqueOrThrow({ where: { id: rows[0].id } });
}

export class FulfillmentService {
  static async createWarehouse(input: { code: string; name: string; address?: string }, userId: string) {
    return prisma.warehouse.create({
      data: {
        ...input,
        lastUpdatedById: userId,
        lastUpdateAction: 'CREATE_WAREHOUSE',
        lastUpdateDetails: JSON.stringify({ code: input.code, name: input.name }),
        lastUpdatedAt: new Date(),
      },
    });
  }

  static async listWarehouses() {
    return prisma.warehouse.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
  }

  static async listProducts(warehouseId?: string) {
    const ratio = await currentExportRatio();
    const skus = await prisma.sku.findMany({
      where: { product: { isActive: true }, unitOfMeasure: { isActive: true } },
      orderBy: [{ product: { name: 'asc' } }, { code: 'asc' }],
      include: {
        product: { include: { category: true } },
        pricings: {
          where: { effectiveFrom: { lte: new Date() }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }] },
          orderBy: { effectiveFrom: 'desc' },
          take: 1,
        },
        inventories: warehouseId ? { where: { warehouseId } } : true,
      },
    });
    return skus.map((sku) => ({
      id: sku.id,
      skuId: sku.id,
      code: sku.product.code,
      name: sku.product.name,
      category: sku.product.category.name,
      unit: sku.unit,
      importPrice: sku.pricings[0]?.importPrice ?? 0,
      exportPrice: sku.pricings[0] ? calculateExportPrice(sku.pricings[0].importPrice, ratio) : null,
      stock: sku.inventories.reduce((total, inventory) => total + inventory.onHand - inventory.reserved, 0),
      reserved: sku.inventories.reduce((total, inventory) => total + inventory.reserved, 0),
    }));
  }

  static async listInventory(query: { warehouseId?: string; page: number; limit: number }) {
    const where: Prisma.InventoryWhereInput = {
      warehouse: { isActive: true },
      ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
    };
    const [total, items] = await prisma.$transaction([
      prisma.inventory.count({ where }),
      prisma.inventory.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: [{ warehouse: { name: 'asc' } }, { sku: { code: 'asc' } }],
        include: { warehouse: true, sku: { include: { product: true } } },
      }),
    ]);
    return { items, pagination: { total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) } };
  }

  static async listMovements(query: { warehouseId?: string; skuId?: string; page: number; limit: number }) {
    const where: Prisma.InventoryMovementWhereInput = {
      ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
      ...(query.skuId ? { skuId: query.skuId } : {}),
    };
    const [total, items] = await prisma.$transaction([
      prisma.inventoryMovement.count({ where }),
      prisma.inventoryMovement.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { createdAt: 'desc' },
        include: { warehouse: true, sku: { include: { product: true } } },
      }),
    ]);
    return { items, pagination: { total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) } };
  }

  static async listReceipts(query: { warehouseId?: string; page: number; limit: number }) {
    const where: Prisma.PurchaseReceiptWhereInput = query.warehouseId ? { warehouseId: query.warehouseId } : {};
    const [total, items] = await prisma.$transaction([
      prisma.purchaseReceipt.count({ where }),
      prisma.purchaseReceipt.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { receivedAt: 'desc' },
        include: { warehouse: true, lines: { include: { sku: { include: { product: true } } } } },
      }),
    ]);
    return { items, pagination: { total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) } };
  }

  static async receiveStock(input: ReceiptInput, userId: string) {
    const receipt = await prisma.$transaction(async (tx) => {
      if (input.requestId) {
        const requestId = input.requestId.toLowerCase();
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${requestId}, 2))`;
        if (await tx.purchaseReceipt.findUnique({ where: { requestId } })) {
          throw new AppError('Phiếu nhập này đã được ghi nhận. Hãy kiểm tra danh sách phiếu.', 409, 'DUPLICATE_RECEIPT');
        }
      }
      const warehouse = await tx.warehouse.findFirst({ where: { id: input.warehouseId, isActive: true } });
      if (!warehouse) throw new NotFoundError('Kho hàng', input.warehouseId);
      const lines = [];
      const pricingBySku = new Map<string, { unitCost: number; exportPrice: number }>();
      const config = await readQD3ExportPriceConfig(tx);
      const ratio = config.exportPriceRatio ?? 1.02;
      if (!Number.isFinite(ratio) || ratio <= 0) throw new ValidationError('Cấu hình tỷ lệ giá xuất QĐ3 không hợp lệ');
      // Lock the same SKU rows as price revisions, in a fixed order across warehouses.
      for (const skuId of input.lines.map(line => line.skuId).sort()) {
        await tx.$queryRaw`SELECT "id" FROM "Sku" WHERE "id" = ${skuId} FOR UPDATE`;
      }
      for (const line of input.lines) {
        const sku = await tx.sku.findFirst({
          where: { id: line.skuId, product: { isActive: true }, unitOfMeasure: { isActive: true } },
          include: { pricings: { where: { effectiveFrom: { lte: input.receivedAt ? new Date(input.receivedAt) : new Date() }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: input.receivedAt ? new Date(input.receivedAt) : new Date() } }] }, orderBy: { effectiveFrom: 'desc' }, take: 1 } },
        });
        if (!sku) throw new NotFoundError('SKU', line.skuId);
        const unitCost = line.unitCost ?? sku.pricings[0]?.importPrice;
        if (unitCost === undefined) throw new ValidationError(`SKU ${sku.code} chưa có giá nhập và chưa chỉ định unitCost`);
        const amount = unitCost * line.quantity;
        if (!Number.isSafeInteger(amount) || amount > MAX_DB_INT) throw new ValidationError('Giá trị dòng phiếu nhập vượt giới hạn lưu trữ');
        const exportPrice = Math.round(unitCost * ratio);
        if (!Number.isSafeInteger(exportPrice) || exportPrice > MAX_DB_INT) throw new ValidationError('Giá xuất tính từ QĐ3 vượt giới hạn lưu trữ');
        pricingBySku.set(sku.id, { unitCost, exportPrice });
        lines.push({ ...line, unitCost, amount });
      }

      const result = await tx.purchaseReceipt.create({
        data: {
          lastUpdatedById: userId,
          lastUpdateAction: 'RECEIVE_STOCK',
          lastUpdateDetails: JSON.stringify({ warehouseId: input.warehouseId }),
          lastUpdatedAt: new Date(),
          requestId: input.requestId,
          receiptNumber: code('PN'),
          warehouseId: input.warehouseId,
          receivedAt: input.receivedAt ? new Date(input.receivedAt) : new Date(),
          notes: input.notes,
          createdById: userId,
          lines: { create: lines.map(({ skuId, quantity, unitCost, amount }) => ({ skuId, quantity, unitCost, amount })) },
        },
        include: { warehouse: true, lines: { include: { sku: { include: { product: true } } } } },
      });

      for (const line of lines) {
        const inventory = await lockInventory(tx, input.warehouseId, line.skuId);
        if (inventory.onHand + line.quantity > MAX_DB_INT) throw new ValidationError('Tồn kho vượt giới hạn lưu trữ');
        await tx.inventory.update({
          where: { warehouseId_skuId: { warehouseId: input.warehouseId, skuId: line.skuId } },
          data: { onHand: { increment: line.quantity } },
        });
        await tx.inventoryMovement.create({
          data: { warehouseId: input.warehouseId, skuId: line.skuId, type: 'RECEIPT', quantity: line.quantity, referenceType: 'PURCHASE_RECEIPT', referenceId: result.id, notes: input.notes },
        });
      }
      for (const [skuId, pricing] of pricingBySku) {
        const latest = await tx.pricing.findFirst({ where: { skuId }, orderBy: { effectiveFrom: 'desc' } });
        const effectiveFrom = new Date(Math.max(Date.now(), (latest?.effectiveFrom.getTime() ?? 0) + 1));
        await tx.pricing.updateMany({
          where: { skuId, effectiveFrom: { lte: effectiveFrom }, effectiveTo: null },
          data: { effectiveTo: effectiveFrom },
        });
        await tx.pricing.create({ data: { skuId, receiptId: result.id, importPrice: pricing.unitCost, exportPrice: pricing.exportPrice, effectiveFrom } });
      }
      return result;
    });
    return receipt;
  }

  static async cancelReceipt(id: string, userId: string, reason: string) {
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "PurchaseReceipt" WHERE id = ${id} FOR UPDATE`;
      const receipt = await tx.purchaseReceipt.findUnique({ where: { id }, include: { lines: { orderBy: { skuId: 'asc' } } } });
      if (!receipt || receipt.cancelledAt) throw new ValidationError('Phiếu nhập không tồn tại hoặc đã hủy');
      const { warehouseId } = receipt;
      for (const { skuId, quantity } of receipt.lines) {
        await tx.$queryRaw`SELECT id FROM "Sku" WHERE id = ${skuId} FOR UPDATE`;
        const stock = await lockInventory(tx, warehouseId, skuId);
        if (stock.onHand - stock.reserved < quantity) throw new ValidationError('Không đủ tồn khả dụng sau khi trừ hàng đang giữ');
        const price = await tx.pricing.findFirst({ where: { skuId, receiptId: id }, orderBy: { effectiveFrom: 'desc' } });
        if (!price) throw new ValidationError('Phiếu cũ chưa liên kết lịch sử giá. Cần đối soát trước khi hủy');
        if (!price.effectiveTo) {
          // Append a revision so historical queries still see the price in effect at sale time.
          const prior = await tx.pricing.findFirst({
            where: { skuId, effectiveFrom: { lt: price.effectiveFrom },
              OR: [{ receiptId: null }, { receipt: { cancelledAt: null, id: { not: id } } }] },
            orderBy: { effectiveFrom: 'desc' },
          });
          const effectiveFrom = new Date(Math.max(Date.now(), price.effectiveFrom.getTime() + 1));
          await tx.pricing.update({ where: { id: price.id }, data: { effectiveTo: effectiveFrom } });
          if (prior) await tx.pricing.create({ data: { skuId, effectiveFrom, receiptId: prior.receiptId,
            importPrice: prior.importPrice, exportPrice: prior.exportPrice } });
        } else throw new ValidationError('Đã có giá mới hơn. Chỉ hủy phiếu nhập tạo giá hiện hành');
        await tx.inventory.update({ where: { id: stock.id }, data: { onHand: { decrement: quantity } } });
        await tx.inventoryMovement.create({ data: { warehouseId, skuId, type: 'RECEIPT_CANCEL', quantity: -quantity,
          referenceType: 'PURCHASE_RECEIPT', referenceId: id, notes: reason } });
      }
      const now = new Date();
      return tx.purchaseReceipt.update({ where: { id }, data: { cancelledAt: now, cancelReason: reason,
        lastUpdatedAt: now, lastUpdatedById: userId, lastUpdateAction: 'CANCEL_RECEIPT', lastUpdateDetails: JSON.stringify({ reason }) } });
    });
  }

  static async listOrders(query: { dealerId?: string; status?: string; page: number; limit: number }, scopedDealerId?: string) {
    const dealerId = scopedDealerId ?? query.dealerId;
    const where: Prisma.SalesOrderWhereInput = {
      ...(dealerId ? { dealerId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [total, items] = await prisma.$transaction([
      prisma.salesOrder.count({ where }),
      prisma.salesOrder.findMany({
        where,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        orderBy: { createdAt: 'desc' },
        include: orderDetails,
      }),
    ]);
    return { items, pagination: { total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) } };
  }

  static async getOrder(id: string, scopedDealerId?: string) {
    const order = await prisma.salesOrder.findUnique({ where: { id }, include: orderDetails });
    if (!order || (scopedDealerId && scopedDealerId !== order.dealerId)) throw new NotFoundError('Đơn hàng', id);
    return order;
  }

  static async createOrder(input: OrderInput, userId: string, editId?: string) {
    const dealer = await prisma.dealer.findUnique({ where: { id: input.dealerId } });
    if (!dealer) throw new NotFoundError('Đại lý', input.dealerId);
    if (dealer.status !== 'ACTIVE') throw new ValidationError('Chỉ đại lý đang hoạt động mới được tạo đơn');
    const warehouse = await prisma.warehouse.findFirst({ where: { id: input.warehouseId, isActive: true } });
    if (!warehouse) throw new NotFoundError('Kho hàng', input.warehouseId);

    const order = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "BusinessRule" WHERE "code" = 'QD3' FOR SHARE`;
      const items = [];
      for (const item of input.items) {
        const sku = await tx.sku.findFirst({
          where: { id: item.skuId, product: { isActive: true }, unitOfMeasure: { isActive: true } },
          include: {
            pricings: {
              where: { effectiveFrom: { lte: new Date() }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }] },
              orderBy: { effectiveFrom: 'desc' },
              take: 1,
            },
          },
        });
        if (!sku || !sku.pricings[0]) throw new ValidationError(`SKU ${item.skuId} không tồn tại hoặc chưa có giá bán hiệu lực`);
        const price = (await getEffectivePrice(sku.id, new Date(), tx)).exportPrice;
        const amount = price * item.quantity;
        if (!Number.isSafeInteger(amount) || amount > MAX_DB_INT) throw new ValidationError('Giá trị dòng hàng vượt giới hạn lưu trữ');
        items.push({ skuId: sku.id, unit: sku.unit, quantity: item.quantity, unitPrice: price, amount });
      }
      const totalAmount = items.reduce((sum, item) => sum + item.amount, 0);
      if (!Number.isSafeInteger(totalAmount) || totalAmount <= 0 || totalAmount > MAX_DB_INT) throw new ValidationError('Tổng đơn hàng vượt giới hạn lưu trữ');
      const paidAmount = input.paidAmount ?? 0;
      if (paidAmount > totalAmount) throw new ValidationError('Số tiền trả không được vượt quá tổng giá trị đơn hàng');
      const remainingAmount = totalAmount - paidAmount;
      if (editId) {
        await tx.$queryRaw`SELECT id FROM "SalesOrder" WHERE id = ${editId} FOR UPDATE`;
        const old = await tx.salesOrder.findUnique({ where: { id: editId } });
        if (!old || old.status !== 'PENDING_APPROVAL') throw new ValidationError('Chỉ sửa được phiếu chờ duyệt');
        if (input.dealerId !== old.dealerId) throw new ValidationError('Không thể đổi đại lý trên phiếu đã lập');
        return tx.salesOrder.update({ where: { id: editId }, data: {
          totalAmount, paidAmount, remainingAmount, warehouseId: input.warehouseId,
          issueDate: input.issueDate ? new Date(input.issueDate) : old.issueDate,
          notes: input.notes, items: { deleteMany: {}, create: items },
          lastUpdatedAt: new Date(), lastUpdatedById: userId, lastUpdateAction: 'EDIT_ORDER',
          lastUpdateDetails: JSON.stringify({ previousTotal: old.totalAmount }),
        }, include: orderDetails });
      }
      return tx.salesOrder.create({
        data: {
          lastUpdatedById: userId,
          lastUpdateAction: 'CREATE_ORDER',
          lastUpdateDetails: JSON.stringify({ warehouseId: input.warehouseId }),
          lastUpdatedAt: new Date(),
          orderNumber: code('DH'),
          dealerId: input.dealerId,
          warehouseId: input.warehouseId,
          status: 'PENDING_APPROVAL',
          totalAmount,
          paidAmount,
          remainingAmount,
          issueDate: input.issueDate ? new Date(input.issueDate) : new Date(),
          notes: input.notes,
          createdById: userId,
          items: { create: items },
        },
        include: orderDetails,
      });
    });
    return order;
  }

  static async approveOrder(id: string, userId: string) {
    const order = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${id} FOR UPDATE`;
      const initial = await tx.salesOrder.findUnique({ where: { id }, include: { items: true } });
      if (!initial) throw new NotFoundError('Đơn hàng', id);
      await tx.$queryRaw`SELECT "id" FROM "Dealer" WHERE "id" = ${initial.dealerId} FOR UPDATE`;
      const fresh = await tx.salesOrder.findUnique({ where: { id }, include: { items: true } });
      if (!fresh) throw new NotFoundError('Đơn hàng', id);
      if (fresh.status !== 'PENDING_APPROVAL') throw new ValidationError(`Không thể duyệt đơn ở trạng thái ${fresh.status}`);
      if (!fresh.warehouseId) throw new ValidationError('Đơn hàng chưa được gán kho');

      const dealerRef = await tx.dealer.findUnique({ where: { id: fresh.dealerId }, select: { tierId: true } });
      if (!dealerRef) throw new ValidationError('Đại lý không tồn tại hoặc không hoạt động');
      await tx.$queryRaw`SELECT "id" FROM "DealerTier" WHERE "id" = ${dealerRef.tierId} FOR SHARE`;
      const dealer = await tx.dealer.findUnique({ where: { id: fresh.dealerId }, include: { tier: true } });
      if (!dealer || dealer.status !== 'ACTIVE') throw new ValidationError('Đại lý không tồn tại hoặc không hoạt động');
      const maxDebt = dealer.tier.maxDebt;
      if (!Number.isSafeInteger(maxDebt) || maxDebt < 0) throw new ValidationError('Cấu hình hạn mức nợ QĐ3 không hợp lệ');
      const committed = await tx.salesOrder.aggregate({
        where: { dealerId: dealer.id, status: { in: ['APPROVED', 'PROCESSING', 'SHIPPED'] }, id: { not: id } },
        _sum: { remainingAmount: true },
      });
      const pendingApprovedOrders = committed._sum.remainingAmount ?? 0;
      const expectedDebt = dealer.currentDebt + pendingApprovedOrders + fresh.remainingAmount;
      if (expectedDebt > maxDebt) {
        throw new BusinessRuleViolationError('QD3', 'Đơn hàng vượt hạn mức nợ sau khi tính các đơn đã duyệt chưa lập hóa đơn', {
          currentDebt: dealer.currentDebt, pendingApprovedOrders, orderAmount: fresh.remainingAmount, maxDebtAllowed: maxDebt,
        });
      }

      for (const item of fresh.items) {
        const inventory = await lockInventory(tx, fresh.warehouseId, item.skuId);
        const available = inventory.onHand - inventory.reserved;
        if (available < item.quantity) {
          throw new AppError(`Tồn kho không đủ cho SKU ${item.skuId}`, 409, 'INSUFFICIENT_STOCK', { available, requested: item.quantity });
        }
        await tx.inventory.update({ where: { id: inventory.id }, data: { reserved: { increment: item.quantity } } });
        await tx.stockReservation.create({
          data: { salesOrderId: id, orderItemId: item.id, warehouseId: fresh.warehouseId, skuId: item.skuId, quantity: item.quantity },
        });
      }
      await tx.shipment.create({
        data: {
          shipmentNumber: code('GH'), salesOrderId: id, status: 'PREPARING',
          lastUpdatedById: userId, lastUpdateAction: 'APPROVE_ORDER',
          lastUpdateDetails: JSON.stringify({ salesOrderId: id }), lastUpdatedAt: new Date(),
        },
      });
      return tx.salesOrder.update({
        where: { id },
        data: {
          status: 'APPROVED', approvedById: userId, approvedAt: new Date(),
          lastUpdatedById: userId,
          lastUpdateAction: 'APPROVE_ORDER',
          lastUpdateDetails: JSON.stringify({ totalAmount: fresh.totalAmount }),
          lastUpdatedAt: new Date(),
        },
        include: orderDetails,
      });
    });
    return order;
  }

  static async cancelOrder(id: string, userId: string, reason = 'Hủy trước khi giao') {
    const order = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${id} FOR UPDATE`;
      const current = await tx.salesOrder.findUnique({ where: { id }, include: { reservations: true } });
      if (!current) throw new NotFoundError('Đơn hàng', id);
      if (!['PENDING_APPROVAL', 'APPROVED', 'PROCESSING'].includes(current.status)) {
        throw new ValidationError(`Không thể hủy đơn ở trạng thái ${current.status}`);
      }
      for (const reservation of current.reservations.filter((item) => item.status === 'ACTIVE')) {
        await lockInventory(tx, reservation.warehouseId, reservation.skuId);
        await tx.inventory.update({
          where: { warehouseId_skuId: { warehouseId: reservation.warehouseId, skuId: reservation.skuId } },
          data: { reserved: { decrement: reservation.quantity } },
        });
        await tx.stockReservation.update({ where: { id: reservation.id }, data: { status: 'RELEASED' } });
      }
      await tx.shipment.updateMany({ where: { salesOrderId: id, status: 'PREPARING' }, data: { status: 'CANCELLED' } });
      return tx.salesOrder.update({
        where: { id },
        data: {
          status: 'CANCELLED', lastUpdatedById: userId, lastUpdateAction: 'CANCEL_ORDER',
          lastUpdateDetails: JSON.stringify({ reason }), lastUpdatedAt: new Date(),
        },
        include: orderDetails,
      });
    });
    return order;
  }

  static async dispatchShipment(id: string, userId: string) {
    const shipment = await prisma.$transaction(async (tx) => {
      const shipmentRef = await tx.shipment.findUnique({ where: { id }, select: { salesOrderId: true } });
      if (!shipmentRef) throw new NotFoundError('Phiếu giao hàng', id);
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${shipmentRef.salesOrderId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Shipment" WHERE "id" = ${id} FOR UPDATE`;
      const current = await tx.shipment.findUnique({ where: { id }, include: { salesOrder: { include: { reservations: true } } } });
      if (!current) throw new NotFoundError('Phiếu giao hàng', id);
      if (current.status !== 'PREPARING' || current.salesOrder.status !== 'APPROVED') {
        throw new ValidationError(`Không thể xuất kho ở trạng thái giao hàng ${current.status}`);
      }
      for (const reservation of current.salesOrder.reservations.filter((item) => item.status === 'ACTIVE')) {
        const inventory = await lockInventory(tx, reservation.warehouseId, reservation.skuId);
        if (inventory.onHand < reservation.quantity || inventory.reserved < reservation.quantity) {
          throw new AppError('Tồn kho đã thay đổi; không thể xác nhận xuất kho', 409, 'INSUFFICIENT_STOCK');
        }
        await tx.inventory.update({
          where: { id: inventory.id },
          data: { onHand: { decrement: reservation.quantity }, reserved: { decrement: reservation.quantity } },
        });
        await tx.inventoryMovement.create({
          data: { warehouseId: reservation.warehouseId, skuId: reservation.skuId, type: 'SHIPMENT', quantity: -reservation.quantity, referenceType: 'SHIPMENT', referenceId: id },
        });
        await tx.stockReservation.update({ where: { id: reservation.id }, data: { status: 'FULFILLED' } });
      }
      const updated = await tx.shipment.update({
        where: { id },
        data: {
          status: 'SHIPPED', shippedDate: new Date(), lastUpdatedById: userId,
          lastUpdateAction: 'DISPATCH_SHIPMENT', lastUpdateDetails: JSON.stringify({}), lastUpdatedAt: new Date(),
        },
      });
      await tx.salesOrder.update({
        where: { id: current.salesOrderId },
        data: {
          status: 'SHIPPED', lastUpdatedById: userId, lastUpdateAction: 'DISPATCH_SHIPMENT',
          lastUpdateDetails: JSON.stringify({ shipmentId: id }), lastUpdatedAt: new Date(),
        },
      });
      return updated;
    });
    return shipment;
  }

  static async getShipment(id: string) {
    const shipment = await prisma.shipment.findUnique({
      where: { id },
      include: { salesOrder: { include: orderDetails } },
    });
    if (!shipment) throw new NotFoundError('Phiếu giao hàng', id);
    return shipment;
  }

  static async deliverShipment(id: string, userId: string) {
    const { OrderIntegrationService } = await import('../integration/order-integration.service.js');
    return prisma.$transaction(async (tx) => {
      const shipmentRef = await tx.shipment.findUnique({ where: { id }, select: { salesOrderId: true } });
      if (!shipmentRef) throw new NotFoundError('Phiếu giao hàng', id);
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${shipmentRef.salesOrderId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "Shipment" WHERE "id" = ${id} FOR UPDATE`;
      const current = await tx.shipment.findUnique({ where: { id } });
      if (!current) throw new NotFoundError('Phiếu giao hàng', id);
      if (current.status !== 'SHIPPED' && current.status !== 'DELIVERED') {
        throw new ValidationError(`Không thể xác nhận giao ở trạng thái ${current.status}`);
      }
      const shipment = current.status === 'DELIVERED' ? current : await tx.shipment.update({
        where: { id },
        data: {
          status: 'DELIVERED', deliveredAt: new Date(), lastUpdatedById: userId,
          lastUpdateAction: 'DELIVER_SHIPMENT', lastUpdateDetails: JSON.stringify({}), lastUpdatedAt: new Date(),
        },
      });
      const invoicing = await OrderIntegrationService.processShipmentDeliveryToInvoice({ salesOrderId: shipment.salesOrderId, userId }, tx);
      await tx.salesOrder.update({
        where: { id: shipment.salesOrderId },
        data: {
          status: 'COMPLETED', lastUpdatedById: userId, lastUpdateAction: 'DELIVER_SHIPMENT',
          lastUpdateDetails: JSON.stringify({ shipmentId: id, invoiceId: invoicing.invoice?.id ?? null }), lastUpdatedAt: new Date(),
        },
      });
      return {
        shipment,
        salesOrderId: shipment.salesOrderId,
        shipmentId: shipment.id,
        status: shipment.status,
        invoicing,
      };
    });
  }
}
