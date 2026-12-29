import prisma from '../../../config/prisma.js';
import { CreateInvoiceInput, QueryInvoiceInput } from './invoice.schema.js';
import { BusinessRuleViolationError, NotFoundError, ValidationError } from '../../../middleware/error.middleware.js';
import { DebtTransactionType, InvoiceStatus } from '../../../config/constants.js';
import type { Prisma } from '@prisma/client';

type CurrentActor = { id: string; role?: string | null };

export class InvoiceService {
  /**
   * Tạo hóa đơn / Phiếu xuất phát sinh công nợ (BM3 -> Invoice)
   * Kiểm tra hạn mức công nợ theo QĐ3 trước khi ghi nhận nợ
   */
  public static async createInvoice(data: CreateInvoiceInput, createdBy?: CurrentActor | string | null) {
    if (data.salesOrderId !== undefined) {
      throw new ValidationError('Hóa đơn gắn với đơn hàng chỉ được lập khi xác nhận giao hàng');
    }
    return prisma.$transaction(tx => this.issueInTransaction(tx, data, createdBy));
  }

  static async issueInTransaction(tx: Prisma.TransactionClient, data: CreateInvoiceInput, createdBy?: CurrentActor | string | null) {
    const actor = typeof createdBy === 'string' ? { id: createdBy, role: null } : createdBy;
    const paidAmount = data.paidAmount ?? 0;
    if (!Number.isSafeInteger(paidAmount) || paidAmount < 0 || paidAmount > data.totalAmount) {
      throw new ValidationError('Số tiền trả ngay phải là số nguyên từ 0 đến tổng hóa đơn');
    }
    const remainingAmount = data.totalAmount - paidAmount;

    // Serialize invoice creation with debt changes and QĐ3 tier updates.
    await tx.$queryRaw`SELECT "id", "tierId" FROM "Dealer" WHERE "id" = ${data.dealerId} FOR UPDATE`;
    const dealerForTier = await tx.dealer.findUnique({ where: { id: data.dealerId }, select: { tierId: true } });
    if (!dealerForTier) throw new NotFoundError('Đại lý', data.dealerId);
    await tx.$queryRaw`SELECT "id" FROM "DealerTier" WHERE "id" = ${dealerForTier.tierId} FOR SHARE`;
    const freshDealer = await tx.dealer.findUnique({ where: { id: data.dealerId }, include: { tier: true } });
    if (!freshDealer) throw new NotFoundError('Đại lý', data.dealerId);

    if (freshDealer.status !== 'ACTIVE') throw new ValidationError('Đại lý không hoạt động');
    // A standalone invoice must not consume credit reserved by approved orders.
    // Delivery itself converts an existing commitment into debt.
    const committed = data.salesOrderId ? 0 : (await tx.salesOrder.aggregate({
      where: { dealerId: data.dealerId, status: { in: ['APPROVED', 'PROCESSING', 'SHIPPED'] } },
      _sum: { remainingAmount: true },
    }))._sum.remainingAmount ?? 0;
    const freshExpectedDebt = freshDealer.currentDebt + remainingAmount + committed;
    const freshMaxDebtAllowed = freshDealer.tier.maxDebt;
    if (freshExpectedDebt > freshMaxDebtAllowed) {
      throw new BusinessRuleViolationError(
        'QD3',
        `Hóa đơn làm công nợ vượt hạn mức cho phép của đại lý.`,
        { currentDebt: freshDealer.currentDebt, pendingApprovedOrders: committed, invoiceAmount: remainingAmount, maxDebtAllowed: freshMaxDebtAllowed }
      );
    }

    const invoiceNumber = data.invoiceNumber || (await this.generateInvoiceNumber(tx));
    const issueDate = data.issueDate ? new Date(data.issueDate) : new Date();
    const dueDate = data.dueDate ? new Date(data.dueDate) : new Date(issueDate.getTime() + 30 * 24 * 60 * 60 * 1000); // 30 days default

    const invoice = await tx.invoice.create({
      data: {
        lastUpdatedById: actor?.id ?? null,
        lastUpdatedByRole: actor?.role ?? null,
        lastUpdateAction: 'ISSUE_INVOICE',
        lastUpdateDetails: JSON.stringify({ dealerId: data.dealerId, totalAmount: data.totalAmount }),
        lastUpdatedAt: new Date(),
        invoiceNumber,
        salesOrderId: data.salesOrderId || null,
        dealerId: data.dealerId,
        totalAmount: data.totalAmount,
        paidAmount,
        remainingAmount,
        status: remainingAmount === 0 ? InvoiceStatus.PAID : paidAmount > 0 ? InvoiceStatus.PARTIALLY_PAID : InvoiceStatus.UNPAID,
        issueDate,
        dueDate,
        notes: data.notes || `Hóa đơn xuất hàng ${invoiceNumber}`,
      },
    });

    const previousBalance = freshDealer.currentDebt;
    const currentBalance = previousBalance + remainingAmount;

    await tx.dealer.update({
      where: { id: data.dealerId },
      data: {
        currentDebt: currentBalance,
        lastUpdatedById: actor?.id ?? null,
        lastUpdatedByRole: actor?.role ?? null,
        lastUpdateAction: 'ISSUE_INVOICE',
        lastUpdateDetails: JSON.stringify({ invoiceNumber, previousDebt: previousBalance, currentDebt: currentBalance }),
        lastUpdatedAt: new Date(),
      },
    });

    const ledgerEntry = await tx.debtLedger.create({
      data: {
        dealerId: data.dealerId,
        transactionType: DebtTransactionType.INVOICE,
        referenceType: 'INVOICE',
        referenceId: invoice.id,
        referenceCode: invoiceNumber,
        debitAmount: remainingAmount,
        creditAmount: 0,
        previousBalance,
        currentBalance,
        notes: data.notes || `Phát sinh công nợ từ hóa đơn ${invoiceNumber}`,
        createdAt: issueDate,
      },
    });

    return {
      invoice,
      previousDebt: previousBalance,
      currentDebt: currentBalance,
      ledgerEntry,
    };
  }

  public static async getInvoices(query: QueryInvoiceInput) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.dealerId) where.dealerId = query.dealerId;
    if (query.salesOrderId) where.salesOrderId = query.salesOrderId;
    if (query.status) where.status = query.status;
    if (query.startDate || query.endDate) {
      where.issueDate = {};
      if (query.startDate) where.issueDate.gte = new Date(query.startDate);
      if (query.endDate) where.issueDate.lte = new Date(query.endDate);
    }

    const [total, items] = await Promise.all([
      prisma.invoice.count({ where }),
      prisma.invoice.findMany({
        where,
        skip,
        take: limit,
        orderBy: { issueDate: 'desc' },
        include: {
          dealer: {
            select: {
              id: true,
              code: true,
              name: true,
              phone: true,
              address: true,
              district: { select: { name: true } },
              tier: { select: { name: true } },
            },
          },
          salesOrder: {
            select: {
              id: true,
              orderNumber: true,
              status: true,
            },
          },
        },
      }),
    ]);

    return {
      items,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  public static async getInvoiceById(id: string) {
    const invoice = await prisma.invoice.findUnique({
      where: { id },
      include: {
        dealer: {
          include: {
            district: true,
            tier: true,
          },
        },
        salesOrder: {
          include: {
            items: {
              include: { sku: { include: { product: true } } },
            },
          },
        },
        allocations: {
          include: {
            payment: true,
          },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundError('Hóa đơn', id);
    }

    return invoice;
  }

  private static async generateInvoiceNumber(tx: Prisma.TransactionClient): Promise<string> {
    const today = new Date();
    const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
    const prefix = `HD-${dateStr}-`;

    // Different dealers can issue documents with the same daily prefix concurrently.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${prefix}, 0))`;
    const count = await tx.invoice.count({
      where: {
        invoiceNumber: { startsWith: prefix },
      },
    });

    const sequence = (count + 1).toString().padStart(4, '0');
    return `${prefix}${sequence}`;
  }
}

