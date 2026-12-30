import { Router } from 'express';
import { InvoiceController } from './invoice.controller.js';
import { authenticate, requireAction } from '../../../middleware/auth.middleware.js';
import { validateRequest } from '../../../middleware/validate.middleware.js';
import { createInvoiceSchema, queryInvoiceSchema } from './invoice.schema.js';
import { UserRole } from '../../../config/constants.js';

const router = Router();

// POST /api/v1/invoices - Lập hóa đơn/phát sinh công nợ (Admin, Accountant, Sales)
router.post(
  '/',
  authenticate,
  requireAction('invoices.write', UserRole.ADMIN, UserRole.ACCOUNTANT, UserRole.SALES),
  validateRequest({ body: createInvoiceSchema }),
  InvoiceController.createInvoice
);

// GET /api/v1/invoices - Danh sách hóa đơn
router.get(
  '/',
  authenticate,
  requireAction('invoices', 'ADMIN', 'DEALER', 'SALES', 'ACCOUNTANT', 'WAREHOUSE'),
  validateRequest({ query: queryInvoiceSchema }),
  InvoiceController.getInvoices
);

// GET /api/v1/invoices/:id - Chi tiết hóa đơn
router.get(
  '/:id',
  authenticate,
  requireAction('invoices', 'ADMIN', 'DEALER', 'SALES', 'ACCOUNTANT', 'WAREHOUSE'),
  InvoiceController.getInvoiceById
);

export default router;

