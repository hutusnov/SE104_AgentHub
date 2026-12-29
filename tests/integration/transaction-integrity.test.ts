import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import prisma from '../../src/config/prisma.js';

describe('Cross-flow integrity (BM2, BM3, BM5)', () => {
  const app = createApp();
  let token: string;
  let warehouseId: string;
  let dealerId: string;
  let skuId: string;

  beforeAll(async () => {
    const login = await request(app).post('/api/v1/auth/login')
      .send({ email: 'admin@agenthub.vn', password: 'password123' });
    token = login.body.data.token;
    warehouseId = (await prisma.warehouse.findUniqueOrThrow({ where: { code: 'KHO-CHINH' } })).id;
    const district = await prisma.district.create({ data: { code: randomUUID(), name: 'Integrity' } });
    const tier = await prisma.dealerTier.create({ data: { name: randomUUID(), maxDebt: 10000000 } });
    dealerId = (await prisma.dealer.create({ data: {
      code: randomUUID(), name: 'Integrity', phone: '0901234567', address: 'Test', email: '',
      districtId: district.id, tierId: tier.id,
    } })).id;
    skuId = (await prisma.sku.findUniqueOrThrow({ where: { code: 'SKU-SP001' } })).id;
  });


  const post = (path: string, data = {}) => request(app).post('/api/v1/' + path)
    .set('Authorization', 'Bearer ' + token).send(data);
  const stock = async () => (await prisma.inventory.findFirst({ where: { skuId, warehouseId } }))?.onHand ?? 0;
  const dealer = () => prisma.dealer.findUniqueOrThrow({ where: { id: dealerId } });
  const receive = (requestId: string) => post('purchase-receipts', {
    requestId, warehouseId, lines: [{ skuId, quantity: 1, unitCost: 320000 }],
  });

  it('BM2 records a retried receipt once but accepts a separate identical purchase', async () => {
    const initial = await stock();
    const id = randomUUID();
    const pair = await Promise.all([receive(id), receive(id)]);
    expect(pair.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await stock()).toBe(initial + 1);
    expect((await receive(randomUUID())).status).toBe(201);
    expect(await stock()).toBe(initial + 2);
  });

  it('BM3 rejects manual links and rolls back delivery on QĐ3 failure before a concurrent retry', async () => {
    await receive(randomUUID());
    const order = (await post('sales-orders', {
      warehouseId, dealerId, items: [{ skuId, quantity: 1 }], paidAmount: 100000,
    })).body.data;
    const other = await prisma.dealer.findUniqueOrThrow({ where: { code: 'DL-002' } });
    const manual = await post('invoices', { dealerId: other.id, salesOrderId: order.id, totalAmount: 1000 });
    expect(manual.status).toBe(400);
    const approval = await post('sales-orders/' + order.id + '/approve');
    const id = approval.body.data.shipments[0].id;
    expect((await post('shipments/' + id + '/dispatch')).status).toBe(200);
    const deliver = () => post('shipments/' + id + '/deliver');
    const where = { id: (await dealer()).tierId };
    const limit = (maxDebt: number) => prisma.dealerTier.update({ where, data: { maxDebt } });
    await limit(order.remainingAmount);
    expect((await post('invoices', { dealerId, totalAmount: 1 })).status).toBe(422);
    await limit(order.remainingAmount - 1);
    expect((await deliver()).status).toBe(422);
    expect((await prisma.shipment.findUniqueOrThrow({ where: { id } })).status).toBe('SHIPPED');
    expect((await prisma.salesOrder.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('SHIPPED');
    expect(await prisma.invoice.count({ where: { salesOrderId: order.id } })).toBe(0);
    expect((await dealer()).currentDebt).toBe(0);
    await limit(order.remainingAmount);
    const pair = await Promise.all([deliver(), deliver()]);
    expect(pair.map(r => r.status)).toEqual([200, 200]);
    const invoice = await prisma.invoice.findUniqueOrThrow({ where: { salesOrderId: order.id } });
    expect(invoice).toMatchObject({ dealerId, totalAmount: order.totalAmount, remainingAmount: order.remainingAmount });
    expect(await prisma.debtLedger.count({ where: { referenceId: invoice.id } })).toBe(1);
    expect((await dealer()).currentDebt).toBe(order.remainingAmount);
    await limit(10000000);
  });

  it('BM5 records one payment per request and respects QĐ5 after retries', async () => {
    const requestId = randomUUID();
    const pay = (id: string, amount: number) => post('payments', { requestId: id, dealerId, amount });
    expect((await post('invoices', { dealerId, totalAmount: 50000 })).status).toBe(201);
    const before = (await dealer()).currentDebt;
    const pair = await Promise.all([pay(requestId, 10000), pay(requestId, 10000)]);
    expect(pair.map(r => r.status).sort()).toEqual([201, 409]);
    expect((await dealer()).currentDebt).toBe(before - 10000);
    expect((await pay(randomUUID(), before - 9999)).status).toBe(422);
    const settle = randomUUID();
    expect((await pay(settle, before - 10000)).status).toBe(201);
    expect((await pay(settle, before - 10000)).status).toBe(409);
    expect((await dealer()).currentDebt).toBe(0);
  });
});
