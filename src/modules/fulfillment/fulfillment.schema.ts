import { z } from 'zod';

import { AppError } from '../../middleware/error.middleware.js';

function mergeLines<T extends { skuId: string; quantity: number; unitCost?: number }>(lines: T[]) {
  const grouped = new Map<string, T>();
  for (const line of lines) {
    const prior = grouped.get(line.skuId);
    if (!prior) {
      grouped.set(line.skuId, { ...line });
      continue;
    }
    if (prior.unitCost !== line.unitCost) {
      throw new AppError('Cùng SKU phải có cùng giá nhập hoặc tách phiếu.', 422, 'CONFLICTING_COST');
    }
    prior.quantity += line.quantity;
    if (prior.quantity > 1_000_000) {
      throw new AppError('Tổng số lượng của một SKU vượt giới hạn.', 422, 'QUANTITY_LIMIT');
    }
  }
  return [...grouped.values()];
}

const pageQuery = {
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
};

const lineSchema = z.object({
  skuId: z.string().min(1),
  quantity: z.number().int().positive().max(1_000_000),
  unitCost: z.number().int().positive().max(2_147_483_647).optional(),
});

export const receiptSchema = z.object({
  requestId: z.string().uuid().optional(),
  warehouseId: z.string().min(1),
  receivedAt: z.string().datetime({ offset: true }).optional(),
  notes: z.string().max(500).optional(),
  lines: z.array(lineSchema).min(1).max(100).transform(mergeLines),
});

export const warehouseSchema = z.object({
  code: z.string().trim().min(1).max(30),
  name: z.string().trim().min(1).max(120),
  address: z.string().max(250).optional(),
});

export const orderSchema = z.object({
  dealerId: z.string().min(1),
  warehouseId: z.string().min(1),
  paidAmount: z.number().int().nonnegative().max(2_147_483_647).optional().default(0),
  issueDate: z.string().datetime({ offset: true }).optional(),
  notes: z.string().max(500).optional(),
  items: z.array(z.object({
    skuId: z.string().min(1),
    quantity: z.number().int().positive().max(1_000_000),
  })).min(1).max(100).transform(mergeLines),
});

export const returnSchema = z.object({
  salesOrderId: z.string().min(1),
  reason: z.string().trim().min(1).max(500),
  notes: z.string().max(500).optional(),
  items: z.array(z.object({
    orderItemId: z.string().min(1),
    quantity: z.number().int().positive().max(1_000_000),
  })).min(1).max(100),
});

export const listQuerySchema = z.object({
  ...pageQuery,
  warehouseId: z.string().optional(),
  skuId: z.string().optional(),
  dealerId: z.string().optional(),
  status: z.string().optional(),
});

export const idSchema = z.object({ id: z.string().min(1) });

export type ReceiptInput = z.infer<typeof receiptSchema>;
export type OrderInput = z.infer<typeof orderSchema>;
export type ReturnInput = z.infer<typeof returnSchema>;
