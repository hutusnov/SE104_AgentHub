import { expect, it } from 'vitest';
import request from 'supertest';
import prisma from '../../src/config/prisma.js';
import { createApp } from '../../src/app.js';
import { generateToken } from '../../src/middleware/auth.middleware.js';

it('limits staff management to admins, enforces custom grants and expires stale access', async () => {
  const app = createApp();
  const staff = '/api/v1/staff';
  const adminUser = await prisma.user.findUniqueOrThrow({ where: { email: 'admin@agenthub.vn' } });
  const admin = 'Bearer ' + generateToken(adminUser);
  const password = 'local-password-42';
  const email = 'staff-actions@example.com';
  const credentials = { email, password };
  const body = { ...credentials, fullName: 'Nhân viên thử', role: 'SALES', permissions: ['payments.write'] };
  const create = (data: object) => request(app).post(staff).set('Authorization', admin).send(data);
  const login = async () => 'Bearer ' + (await request(app).post('/api/v1/auth/login').send(credentials).expect(200)).body.data.token;
  try {
    await create({ ...body, role: 'ADMIN' }).expect(400);
    await create({ ...body, permissions: ['staff'] }).expect(400);
    const user = (await create(body).expect(201)).body.data;
    expect(user.passwordHash).toBeUndefined();
    expect(user.permissions).toContain('payments');
    await create(body).expect(409);
    const token = await login();
    await request(app).get(staff).set('Authorization', token).expect(403);
    await request(app).post(staff).set('Authorization', token).send(body).expect(403);
    await request(app).post('/api/v1/sales-orders/unknown/approve').set('Authorization', token).expect(403);
    await request(app).get('/api/v1/payments').set('Authorization', token).expect(200);
    await request(app).post('/api/v1/payments').set('Authorization', token).send({}).expect(400);
    const patch = (id: string) => request(app).patch(staff + '/' + id).set('Authorization', admin)
      .send({ role: 'WAREHOUSE', permissions: [], updatedAt: user.updatedAt });
    await patch(adminUser.id).expect(409);
    await patch(user.id).expect(200);
    await patch(user.id).expect(409);
    await request(app).get('/api/v1/auth/profile').set('Authorization', token).expect(401);
    const updated = await login();
    await request(app).get('/api/v1/payments').set('Authorization', updated).expect(403);
    await request(app).post('/api/v1/purchase-receipts').set('Authorization', updated).send({}).expect(403);
    const list = (await request(app).get(staff).set('Authorization', admin).expect(200)).body.data.users;
    expect(list.some((u: {id: string}) => u.id === user.id)).toBe(true);
    for (const u of list) {
      expect(u.passwordHash).toBeUndefined();
      expect(['WAREHOUSE','ACCOUNTANT','SALES']).toContain(u.role);
    }
  } finally {
    await prisma.user.deleteMany({ where: { email } });
  }
}, 15000);
