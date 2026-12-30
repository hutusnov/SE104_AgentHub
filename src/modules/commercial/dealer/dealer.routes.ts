import { checkDealer } from '../../duplicate-check.js';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { AppError, NotFoundError } from '../../../middleware/error.middleware.js';
import { Router, type RequestHandler } from 'express';
import { referenceRoutes } from './reference.routes.js';
import prisma from '../../../config/prisma.js';
import { authenticate, requireAction, requireRoles } from '../../../middleware/auth.middleware.js';
import { ForbiddenError } from '../../../middleware/error.middleware.js';
import { DealerService } from './dealer.service.js';
import { createDealerSchema, updateDealerSchema, dealerIdSchema, dealerQuerySchema } from './dealer.schema.js';

const read = requireRoles('ADMIN', 'SALES', 'ACCOUNTANT', 'WAREHOUSE', 'DEALER');
const edit = requireAction('dealers.write', 'ADMIN', 'SALES');
const asyncRoute = (handler: RequestHandler): RequestHandler => (req, res, next) => {
  Promise.resolve().then(() => handler(req, res, next)).catch(next);
};

export const dealerRoutes = Router();
dealerRoutes.use(authenticate);
dealerRoutes.get('/', read, asyncRoute(async (req, res) => {
  const query = dealerQuerySchema.parse(req.query);
  if (req.user!.role === 'DEALER' && !req.user!.dealerId) throw new ForbiddenError('Tài khoản chưa gắn đại lý');
  const result = await DealerService.list(query, req.user!.role === 'DEALER' ? req.user!.dealerId! : undefined);
  res.json({ success: true, data: result.items, pagination: result.pagination });
}));
dealerRoutes.post('/', edit, asyncRoute(async (req, res) => {
  const input = createDealerSchema.parse(req.body);
  await checkDealer(req, input);
  const result = await DealerService.create(input, req.user!);
  res.status(201).json({ success: true, data: result });
}));
dealerRoutes.get('/:id', read, asyncRoute(async (req, res) => {
  const { id } = dealerIdSchema.parse(req.params);
  if (req.user!.role === 'DEALER' && req.user!.dealerId !== id) throw new ForbiddenError();
  res.json({ success: true, data: await DealerService.get(id) });
}));
dealerRoutes.patch('/:id', edit, asyncRoute(async (req, res) => {
  const { id } = dealerIdSchema.parse(req.params);
  const input = updateDealerSchema.parse(req.body);
  await checkDealer(req, input, id);
  const result = await DealerService.update(id, input, req.user!);
  res.json({ success: true, data: result });
}));

export const districtRoutes = Router();
districtRoutes.get('/', authenticate, read, asyncRoute(async (req, res) => {
  const manage = req.user!.role === 'ADMIN' && req.query.includeInactive === 'true';
  const config = await prisma.businessRule.findUnique({ where: { code: 'QD1' } });
  const maxDealers = config ? JSON.parse(config.value).maxDealersPerDistrict : 4;
  const rows = await prisma.district.findMany({
    where: manage ? {} : { isActive: true }, orderBy: { code: 'asc' },
    include: manage ? { _count: { select: { dealers: true } } } : undefined,
  });
  res.json({ success: true, data: rows.map(row => ({ ...row, maxDealers })) });
}));
export const dealerTierRoutes = referenceRoutes();

const password = z.string().min(8).refine(value => value.trim().length >= 8 && Buffer.byteLength(value) <= 72);
const accountFields = { id: true, email: true } as const;
const adminOnly = requireRoles('ADMIN');

dealerRoutes.get('/:id/account', adminOnly, asyncRoute(async (req, res) => {
  const dealer = await prisma.dealer.findUnique({
    where: { id: req.params.id },
    select: { users: { where: { role: 'DEALER' }, select: accountFields } },
  });
  if (!dealer) throw new NotFoundError('Dealer');
  res.json({ success: true, data: dealer.users });
}));

const createAccount = z.object({ email: z.string().trim().email().max(254).toLowerCase(), password }).strict();
const resetAccount = z.object({ userId: z.string().min(1), password }).strict();

function saveAccount(reset: boolean): RequestHandler {
  return asyncRoute(async (req, res) => {
    const input = (reset ? resetAccount : createAccount).parse(req.body);
    const dealerId = req.params.id;
    const passwordHash = await bcrypt.hash(input.password, 10);
    try {
      const result = await prisma.$transaction(async tx => {
        // Serialize issuance with other requests and dealer status changes.
        await tx.$queryRaw`SELECT "id" FROM "Dealer" WHERE "id" = ${dealerId} FOR UPDATE`;
        const dealer = await tx.dealer.findUnique({ where: { id: dealerId } });
        if (!dealer) throw new NotFoundError('Dealer');
        if (dealer.status !== 'ACTIVE') throw new AppError('Đại lý không hoạt động', 409, 'DEALER_INACTIVE');
        const where = { dealerId, role: 'DEALER' };
        if ('userId' in input) {
          const user = await tx.user.findFirst({ where: { ...where, id: input.userId } });
          if (!user) throw new NotFoundError('User');
          return tx.user.update({ where: { id: user.id, ...where }, data: { passwordHash }, select: accountFields });
        }
        if (await tx.user.findFirst({ where })) {
          throw new AppError('Đại lý đã có tài khoản', 409, 'DEALER_ACCOUNT_EXISTS');
        }
        if (await tx.user.findFirst({ where: { email: { equals: input.email, mode: 'insensitive' } } })) {
          throw new AppError('Email đã được sử dụng', 409, 'EMAIL_IN_USE');
        }
        return tx.user.create({ data: { ...where, fullName: dealer.name, email: input.email, passwordHash }, select: accountFields });
      });
      res.status(reset ? 200 : 201).json({ success: true, data: result });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError('Email đã được sử dụng', 409, 'EMAIL_IN_USE');
      }
      throw error;
    }
  });
}

dealerRoutes.post('/:id/account', adminOnly, saveAccount(false));
dealerRoutes.patch('/:id/account/password', adminOnly, saveAccount(true));

const districtBody = z.object({
  code: z.string().trim().min(1).max(32).transform(s => s.toUpperCase()),
  name: z.string().trim().min(1).max(150),
  isActive: z.boolean().optional(),
}).strict();

for (const method of ['post', 'patch'] as const) {
  districtRoutes[method](method === 'post' ? '/' : '/:id', authenticate, requireRoles('ADMIN'), asyncRoute(async (req, res) => {
    try {
      const data = method === 'post'
        ? await prisma.district.create({ data: districtBody.parse(req.body) })
        : await prisma.district.update({ where: { id: req.params.id }, data: districtBody.partial().parse(req.body) });
      res.status(method === 'post' ? 201 : 200).json({ success: true, data });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') throw new AppError('Mã hoặc tên quận đã tồn tại', 409, 'DISTRICT_DUPLICATE');
        if (error.code === 'P2025') throw new NotFoundError('Quận');
      }
      throw error;
    }
  }));
}
