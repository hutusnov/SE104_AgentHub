import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import prisma from '../../src/config/prisma.js';
import { generateToken } from '../../src/middleware/auth.middleware.js';

describe('P3 reference administration and BM1 frontend contract', () => {
  const app = createApp();
  let admin: string, sales: string, dealerToken: string, districtId: string, tierId: string;
  let savedQd1: string, savedQd3: string;
  const ids: string[] = [];
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body = {}, token = admin) =>
    request(app)[method](`/api/v1/${path}`).set('Authorization', `Bearer ${token}`).send(body);
  beforeAll(async () => {
    admin = generateToken(await prisma.user.findUniqueOrThrow({ where: { email: 'admin@agenthub.vn' } }));
    sales = generateToken(await prisma.user.findUniqueOrThrow({ where: { email: 'sales@agenthub.vn' } }));
    dealerToken = generateToken(await prisma.user.findUniqueOrThrow({ where: { email: 'dealer1@agenthub.vn' } }));
    savedQd1 = (await prisma.businessRule.findUniqueOrThrow({ where: { code: 'QD1' } })).value;
    savedQd3 = (await prisma.businessRule.findUniqueOrThrow({ where: { code: 'QD3' } })).value;
  });
  afterAll(async () => {
    await prisma.dealer.deleteMany({ where: { id: { in: ids } } });
    if (tierId) await prisma.dealerTier.deleteMany({ where: { id: tierId } });
    if (districtId) await prisma.district.deleteMany({ where: { id: districtId } });
    await prisma.businessRule.update({ where: { code: 'QD1' }, data: { value: savedQd1 } });
    await prisma.businessRule.update({ where: { code: 'QD3' }, data: { value: savedQd3 } });
    await prisma.$disconnect();
  });
  it('manages districts as Admin and protects against duplicates', async () => {
    const body = { code: 'REF-Q', name: 'Quận P3 tham chiếu' };
    expect((await call('post', 'districts', body, sales)).status).toBe(403);
    districtId = (await call('post','districts',body)).body.data.id;
    expect((await call('post','districts',{ ...body, code: 'ref-q' })).status).toBe(409);
    expect((await call('patch', 'districts/' + districtId, { isActive: false })).status).toBe(200);
    expect((await call('get', 'districts')).body.data.map((d: {id:string}) => d.id)).not.toContain(districtId);
    expect((await call('patch', 'districts/' + districtId, { isActive: true })).status).toBe(200);
    expect((await call('post', 'dealer-tiers', { name: 'Forbidden', maxDebt: 0 }, sales)).status).toBe(403);
  });
  it('allows extra tiers and confirms reductions on the tier itself', async () => {
    const created = await call('post', 'dealer-tiers', { name: 'Loại P3 test', maxDebt: 123456 });
    expect(created.status).toBe(201);
    tierId = created.body.data.id;
    expect((await call('patch', 'dealer-tiers/' + tierId, { maxDebt: 100 })).status).toBe(409);
    expect((await call('patch', 'dealer-tiers/' + tierId + '?confirmReduction=true', { maxDebt: 100 })).body.data.maxDebt).toBe(100);
  });
  it('accepts blank email from Admin and edits historical references without reactivating them', async () => {
    const input = { name: 'Đại Lý Kiểm Thử', phone: '0901234567', address: '123 ABC', email: '', districtId, tierId };
    const created = await call('post', 'dealers', input, sales);
    expect(created.status).toBe(201);
    const dealerId = created.body.data.id;
    ids.push(dealerId);
    const higherTier = await prisma.dealerTier.findUniqueOrThrow({ where: { name: 'Loại 1' } });
    expect((await call('patch', `dealers/${dealerId}`, { tierId: higherTier.id }, sales)).status).toBe(200);
    await prisma.dealer.update({ where: { id: dealerId }, data: { currentDebt: 101 } });
    const overLimit = await call('patch', `dealers/${dealerId}`, { tierId }, sales);
    expect(overLimit.status).toBe(422);
    expect(overLimit.body.code).toBe('RULE_VIOLATION_QD3');
    expect((await prisma.dealer.findUniqueOrThrow({ where: { id: dealerId } })).tierId).toBe(higherTier.id);
    await prisma.dealer.update({ where: { id: dealerId }, data: { currentDebt: 100 } });
    expect((await call('patch', `dealers/${dealerId}`, { tierId }, sales)).status).toBe(200);

    expect((await call('delete', `dealer-tiers/${tierId}`)).status).toBe(409);
    await prisma.district.update({ where: { id: districtId }, data: { isActive: false } });
    expect((await call('patch', `dealer-tiers/${tierId}`, { isActive: false })).status).toBe(200);
    const updated = await call('patch', `dealers/${dealerId}`, { ...input, address: '456 ABC' }, sales);
    expect(updated.status).toBe(200);
    expect(updated.body.data.email).toBe('');
    expect((await call('post', 'dealers', input, sales)).status).toBe(422);

    expect((await call('get', 'dealer-tiers?includeInactive=true', {}, dealerToken)).body.data.some((t: { id: string }) => t.id === tierId)).toBe(false);
    expect((await call('get', 'dealers?search=kiểm%20thử', {}, sales)).body.data.some((d: { id: string }) => d.id === dealerId)).toBe(true);
    await prisma.dealer.delete({ where: { id: dealerId } });
    expect((await call('delete', `dealer-tiers/${tierId}`)).status).toBe(204);
    const config = await call('get', 'business-rules/QD3');
    expect(config.body.data.config).not.toHaveProperty('tierDebtLimits');
  });
});
