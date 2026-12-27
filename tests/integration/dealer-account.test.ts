import { expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import prisma from '../../src/config/prisma.js';
import { generateToken } from '../../src/middleware/auth.middleware.js';

it('provisions one scoped account, resets credentials and blocks suspended dealers', async () => {
  const app = createApp();
  const token = async (email: string) => generateToken(await prisma.user.findUniqueOrThrow({ where: { email } }));
  const admin = 'Bearer ' + await token('admin@agenthub.vn');
  const sales = 'Bearer ' + await token('sales@agenthub.vn');
  const dealer = await prisma.dealer.findUniqueOrThrow({ where: { code: 'DL-003' } });
  const path = '/api/v1/dealers/' + dealer.id + '/account';
  const payload = { email: 'access-test@example.com', password: 'initial-demo-123' };
  const create = (auth: string, data: object) => request(app).post(path).set('Authorization', auth).send(data);
  const login = (password: string) => request(app).post('/api/v1/auth/login').send({ email: payload.email, password });
  const profile = (jwt: string) => request(app).get('/api/v1/auth/profile').auth(jwt, { type: 'bearer' });
  try {
    await create(sales, payload).expect(403);
    await create(admin, { ...payload, role: 'ADMIN' }).expect(400);
    await create(admin, { ...payload, email: 'ADMIN@agenthub.vn' }).expect(409);
    const results = await Promise.all([create(admin, payload), create(admin, payload)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const account = results.find(r => r.status === 201)!.body.data;
    expect(account).not.toHaveProperty('passwordHash');
    const first = (await login(payload.password).expect(200)).body.data;
    expect(first.user).toMatchObject({ role: 'DEALER', dealerId: dealer.id });
    await profile(first.token).expect(200);
    const reset = (userId: string) => request(app).patch(path + '/password').set('Authorization', admin)
      .send({ userId, password: 'updated-demo-123' });
    await reset('wrong-account').expect(404);
    await reset(account.id).expect(200);
    await login(payload.password).expect(401);
    await profile(first.token).expect(401);
    const second = (await login('updated-demo-123').expect(200)).body.data;
    const status = (value: string) => request(app).patch('/api/v1/dealers/' + dealer.id)
      .set('Authorization', admin).send({ status: value });
    await status('SUSPENDED').expect(200);
    await profile(second.token).expect(401);
    await login('updated-demo-123').expect(401);
    await status('ACTIVE').expect(200);
    await profile(second.token).expect(401);
    await login('updated-demo-123').expect(200);
  } finally {
    await prisma.user.deleteMany({ where: { email: payload.email, dealerId: dealer.id } });
    await prisma.dealer.update({ where: { id: dealer.id }, data: { status: dealer.status } });
  }
});
