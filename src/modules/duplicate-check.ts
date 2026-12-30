import type { Request } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../config/prisma.js';
import { AppError } from '../middleware/error.middleware.js';

// Clients request an advisory check on first submission. Hard constraints always run.
export function wantsWarning(req: Request) {
  return req.get('X-Duplicate-Check') === 'warn';
}

function warn(message: string): never {
  throw new AppError(message, 409, 'DUPLICATE_WARNING');
}

type Profile = { name: string; phone: string; address: string; email: string };
export async function checkDealer(req: Request, patch: Partial<Profile>, id?: string) {
  if (!wantsWarning(req)) return;
  const old = id ? await prisma.dealer.findUnique({ where: { id } }) : null;
  if (id && !old) return;
  const { name, phone, address, email } = { ...old, ...patch };
  if (!name || !phone || !address) return;
  const [match] = await prisma.$queryRaw<Array<{ same: boolean; name: boolean; phone: boolean; email: boolean }>>`
    WITH matches AS (
      SELECT agenthub_key(name) = agenthub_key(${name}) AS name,
             agenthub_phone(phone) = agenthub_phone(${phone}) AS phone,
             agenthub_key(address) = agenthub_key(${address}) AS address,
             email <> '' AND agenthub_key(email) = agenthub_key(${email ?? ''}) AS email
      FROM "Dealer" WHERE id IS DISTINCT FROM ${id ?? null}::text
    )
    SELECT bool_or(name AND phone AND address) AS same,
           bool_or(name) AS name, bool_or(phone) AS phone, bool_or(email) AS email FROM matches`;
  if (match.same) throw new AppError('Đã có đại lý cùng tên, điện thoại và địa chỉ.', 409, 'DEALER_EXISTS');
  const fields = [
    match.name && name !== old?.name && 'tên',
    match.phone && phone !== old?.phone && 'số điện thoại',
    match.email && email !== old?.email && 'email',
  ].filter(Boolean);
  if (fields.length) warn('Hồ sơ khác đã sử dụng ' + fields.join(', ') + ' này.');
}

const names = { product: Prisma.sql`"Product"`, warehouse: Prisma.sql`"Warehouse"`, promotion: Prisma.sql`"Promotion"` };
type NamedInput = { name?: string; skuId?: string; effectiveFrom?: Date; effectiveTo?: Date; isActive?: boolean };
export async function checkName(req: Request, kind: keyof typeof names, data: NamedInput, id?: string) {
  if (!wantsWarning(req)) return;
  const messages: string[] = [];
  if (data.name) {
    const matches = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM ${names[kind]} WHERE id IS DISTINCT FROM ${id ?? null}::text
      AND agenthub_key(name) = agenthub_key(${data.name}) LIMIT 1`;
    const label = { product: 'mặt hàng', warehouse: 'kho', promotion: 'khuyến mãi' }[kind];
    if (matches.length) messages.push('Đã có ' + label + ' cùng tên.');
  }
  if (kind === 'promotion') {
    const old = id ? await prisma.promotion.findUnique({ where: { id } }) : null;
    const { skuId, effectiveFrom, effectiveTo, isActive } = { ...old, ...data };
    if (isActive && skuId && effectiveFrom && effectiveTo && await prisma.promotion.findFirst({
      where: { id: id ? { not: id } : undefined, skuId, isActive: true,
        effectiveFrom: { lt: effectiveTo }, effectiveTo: { gt: effectiveFrom } },
    })) messages.push('SKU này đã có khuyến mãi trùng thời gian áp dụng.');
  }
  if (messages.length) warn(messages.join(' '));
}

const recent = () => new Date(Date.now() - 5 * 60_000);
export async function checkPayment(req: Request, data: {
  dealerId: string; amount: number; paymentMethod?: string; requestId?: string;
}) {
  if (!wantsWarning(req)) return;
  const { dealerId, amount, paymentMethod, requestId } = data;
  if (requestId && await prisma.payment.findUnique({ where: { requestId } })) return;
  if (await prisma.payment.findFirst({
    where: { cancelledAt: null, dealerId, amount, paymentMethod, createdAt: { gte: recent() } },
  })) warn('Đại lý đã có phiếu thu cùng số tiền và phương thức trong 5 phút qua.');
}

export async function checkOrder(req: Request, data: {
  warehouseId: string; dealerId: string; items: Array<{ skuId: string; quantity: number }>;
}) {
  if (!wantsWarning(req)) return;
  const { dealerId, warehouseId, items } = data;
  const orders = await prisma.salesOrder.findMany({
    where: { dealerId, warehouseId, status: { not: 'CANCELLED' }, createdAt: { gte: recent() } },
    select: { items: { select: { skuId: true, quantity: true } } },
  });
  const qty = new Map(items.map(line => [line.skuId, line.quantity]));
  if (orders.some(order => order.items.length === qty.size &&
    order.items.every(line => qty.get(line.skuId) === line.quantity))) {
    warn('Đại lý đã đặt cùng mặt hàng và số lượng tại kho này trong 5 phút qua.');
  }
}
