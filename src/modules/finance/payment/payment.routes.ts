import { Router } from 'express';
import { PaymentController } from './payment.controller.js';
import { authenticate, requireAction } from '../../../middleware/auth.middleware.js';
import { validateRequest } from '../../../middleware/validate.middleware.js';
import { createPaymentSchema, queryPaymentSchema } from './payment.schema.js';
import { UserRole } from '../../../config/constants.js';

const router = Router();

// POST /api/v1/payments - Lập phiếu thu tiền (BM5). Only Admin and Accountant can create
router.post(
  '/',
  authenticate,
  requireAction('payments.write', UserRole.ADMIN, UserRole.ACCOUNTANT),
  validateRequest({ body: createPaymentSchema }),
  PaymentController.createPayment
);

// GET /api/v1/payments - Danh sách phiếu thu. Admin, Accountant, Sales, Dealer (own)
router.get(
  '/',
  authenticate,
  requireAction('payments', 'ADMIN', 'DEALER', 'SALES', 'ACCOUNTANT', 'WAREHOUSE'),
  validateRequest({ query: queryPaymentSchema }),
  PaymentController.getPayments
);

// GET /api/v1/payments/:id - Chi tiết phiếu thu
router.get(
  '/:id',
  authenticate,
  requireAction('payments', 'ADMIN', 'DEALER', 'SALES', 'ACCOUNTANT', 'WAREHOUSE'),
  PaymentController.getPaymentById
);

import { PaymentService } from './payment.service.js';
import { z } from 'zod';

router.post('/:id/cancel', authenticate, requireAction('payments.write', UserRole.ADMIN, UserRole.ACCOUNTANT),
  async (req, res, next) => {
    try {
      const reason = z.string().trim().min(1).max(500).parse(req.body?.reason);
      res.json({ success: true, data: await PaymentService.cancel(req.params.id, req.user!, reason) });
    } catch (error) { next(error); }
  });

export default router;

