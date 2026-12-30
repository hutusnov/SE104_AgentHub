import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import prisma from '../../config/prisma.js';
import { authenticate, requireRoles } from '../../middleware/auth.middleware.js';

const roles = ['SALES', 'WAREHOUSE', 'ACCOUNTANT'] as const;
const sales = ['SALES'];
const warehouse = ['WAREHOUSE'];
const finance = ['SALES', 'ACCOUNTANT'];
const definitions = {
  'dealers.write': ['Thêm, sửa hồ sơ đại lý', sales],
  'purchase-receipts': ['Xem phiếu nhập', ['WAREHOUSE', 'ACCOUNTANT']],
  'purchase.write': ['Lập phiếu nhập', warehouse],
  'orders.write': ['Lập phiếu xuất', sales],
  'orders.approve': ['Duyệt đơn', sales],
  'orders.cancel': ['Hủy đơn trước xuất kho', sales],
  'shipments.dispatch': ['Xuất kho', warehouse],
  'shipments.deliver': ['Xác nhận giao hàng', warehouse],
  'payments': ['Xem phiếu thu', finance],
  'payments.write': ['Lập phiếu thu', ['ACCOUNTANT']],
  'invoices': ['Xem hóa đơn', finance],
  'invoices.write': ['Lập hóa đơn độc lập qua API', finance],
  'reports.sales': ['Xem báo cáo doanh số', finance],
  'reports.debt': ['Xem báo cáo công nợ', ['ACCOUNTANT']],
  'returns.write': ['Tạo yêu cầu trả hàng qua API', sales],
  'returns.approve': ['Duyệt hoặc từ chối trả hàng qua API', sales],
  'returns.receive': ['Nhận hàng trả qua API', warehouse],
  'commercial.write': ['Sửa danh mục thương mại qua API', sales],
} satisfies Record<string, [string, string[]]>;
const options = Object.entries(definitions).map(([key, [label, defaults]]) => ({ key, label, defaults }));
const access = z.object({
  role: z.enum(roles),
  permissions: z.array(z.enum(Object.keys(definitions) as [string, ...string[]])).max(options.length)
    .transform(values => {
      const result = new Set(values);
      if (result.has('purchase.write')) result.add('purchase-receipts');
      if (result.has('payments.write')) result.add('payments');
      if (result.has('invoices.write')) result.add('invoices');
      return [...result];
    }),
}).strict();
const create = access.extend({
  fullName: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).refine(p => p.trim().length >= 8 && Buffer.byteLength(p) <= 72),
});
const select = { id: true, email: true, fullName: true, role: true, permissions: true, updatedAt: true };
const scope = { role: { in: [...roles] }, dealerId: null };
const router = Router();
router.use(authenticate, requireRoles('ADMIN'));
router.get('/', async (_req, res, next) => {
  try {
    const users = await prisma.user.findMany({ where: scope, select, orderBy: { fullName: 'asc' } });
    res.json({ success: true, data: { users, options } });
  } catch (error) { next(error); }
});
router.post('/', async (req, res, next) => {
  try {
    const { password, ...fields } = create.parse(req.body);
    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({ data: { ...fields, passwordHash }, select });
    res.status(201).json({ success: true, data: user });
  } catch (error) { next(error); }
});
router.patch('/:id', async (req, res, next) => {
  try {
    const { updatedAt, ...data } = access.extend({ updatedAt: z.string().datetime() }).parse(req.body);
    const result = await prisma.user.updateMany({
      where: { ...scope, id: String(req.params.id), updatedAt: new Date(updatedAt) },
      data: { ...data, updatedAt: new Date(Math.max(Date.now(), Date.parse(updatedAt) + 1)) },
    });
    if (!result.count) return res.status(409).json({ success: false, message: 'Tài khoản đã thay đổi hoặc không hợp lệ. Tải lại danh sách.' });
    res.json({ success: true, data: { updated: true } });
  } catch (error) { next(error); }
});
export default router;
