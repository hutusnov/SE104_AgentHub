import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import prisma from '../../src/config/prisma.js';

describe('Duplicate policy on PostgreSQL', () => {
  const app = createApp();
  let token: string;
  let warehouseId: string;
  let skuId: string;
  let dealerId: string;
  let districtId: string;
  let tierId: string;

  const send = (path: string, data: object, check = true) => request(app).post('/api/v1/' + path)
    .set('Authorization', 'Bearer ' + token).set('X-Duplicate-Check', check ? 'warn' : 'confirmed').send(data);

  beforeAll(async () => {
    const login = await request(app).post('/api/v1/auth/login')
      .send({ email: 'admin@agenthub.vn', password: 'password123' });
    token = login.body.data.token;
    warehouseId = (await prisma.warehouse.findUniqueOrThrow({ where: { code: 'KHO-CHINH' } })).id;
    skuId = (await prisma.sku.findUniqueOrThrow({ where: { code: 'SKU-SP001' } })).id;
    districtId = (await prisma.district.create({ data: { name: 'Quận trùng lặp', code: randomUUID() } })).id;
    tierId = (await prisma.dealerTier.findUniqueOrThrow({ where: { name: 'Loại 1' } })).id;
    dealerId = (await prisma.dealer.create({ data: {
      name: 'Hồ sơ A', phone: '0987654321', address: 'Địa chỉ A', code: randomUUID(),
      email: 'test-dupe@example.org', tierId, districtId,
    } })).id;
  });

  it('BM1 allows shared contacts, rejects equivalent identities even after confirmation', async () => {
    const input = { name: 'Hồ sơ B', phone: '+84 987 654 321', address: 'Địa chỉ B', tierId, districtId };
    expect((await send('dealers', input)).body.code).toBe('DUPLICATE_WARNING');
    expect(await prisma.dealer.count({ where: { districtId } })).toBe(1);
    expect((await send('dealers', input, false)).status).toBe(201);
    const duplicate = { ...input, name: ' HỒ  SƠ b ', phone: '0987654321' };
    expect((await send('dealers', duplicate, false)).status).toBe(409);
    const self = await request(app).patch('/api/v1/dealers/' + dealerId)
      .set('Authorization', 'Bearer ' + token).set('X-Duplicate-Check', 'warn').send({ name: 'Hồ sơ A' });
    expect(self.status).toBe(200);
  });

  it('BM2 combines equal costs, rejects conflicting costs and protects the product/unit pair', async () => {
    const line = { skuId, quantity: 2, unitCost: 320000 };
    const result = await send('purchase-receipts', { warehouseId, lines: [line, line] });
    expect(result.body.data.lines).toMatchObject([{ quantity: 4, amount: 1280000 }]);
    const bad = await send('purchase-receipts', { warehouseId, lines: [line, { ...line, unitCost: 350000 }] }, false);
    expect(bad.body.code).toBe('CONFLICTING_COST');
    const sku = await prisma.sku.findUniqueOrThrow({ where: { id: skuId } });
    expect((await send('skus', { productId: sku.productId, unit: sku.unit, code: 'SKU-SAME-UNIT' }, false)).status).toBe(409);
  });

  it('BM3 compares merged quantities, independent of line splitting', async () => {
    const line = { skuId, quantity: 1 };
    const input = { dealerId, warehouseId, items: [line, line] };
    const first = await send('sales-orders', input);
    expect(first.body.data.items).toMatchObject([{ quantity: 2 }]);
    const again = { ...input, items: [{ skuId, quantity: 2 }] };
    expect((await send('sales-orders', again)).body.code).toBe('DUPLICATE_WARNING');
    expect((await send('sales-orders', again, false)).status).toBe(201);
  });

  it('BM5 confirmation cannot bypass request identity or QĐ5', async () => {
    await send('invoices', { dealerId, totalAmount: 20000 });
    const payment = { dealerId, amount: 10000, requestId: randomUUID() };
    expect((await send('payments', payment)).status).toBe(201);
    expect((await send('payments', payment)).body.code).toBe('DUPLICATE_PAYMENT');
    const next = { ...payment, requestId: randomUUID() };
    expect((await send('payments', next)).body.code).toBe('DUPLICATE_WARNING');
    expect((await send('payments', next, false)).status).toBe(201);
    expect((await send('payments', { ...next, requestId: randomUUID() }, false)).status).toBe(422);
  });

  it('warns for overlapping promotions but rejects overlapping base prices', async () => {
    const data = { name: 'Ưu đãi', code: 'PROMO-AUDIT-1', minimumQuantity: 1, discountPercent: 10, skuId,
      effectiveFrom: '2031-02-01T00:00:00Z', effectiveTo: '2031-03-01T00:00:00Z', isActive: true };
    expect((await send('promotions', data, false)).status).toBe(201);
    const second = { ...data, name: 'Ưu đãi khác', code: 'PROMO-AUDIT-2' };
    expect((await send('promotions', second)).body.code).toBe('DUPLICATE_WARNING');
    expect((await send('promotions', second, false)).status).toBe(201);
    await expect(prisma.pricing.create({ data: { skuId, importPrice: 10, exportPrice: 11 } }))
      .rejects.toThrow(/Pricing_no_overlap/);
  });

  it('normalizes codes, protects catalog names and warns for warehouse names', async () => {
    const name = 'Kho thử nghiệm';
    expect((await send('warehouses', { name, code: 'DUP-W1' })).status).toBe(201);
    expect((await send('warehouses', { name, code: 'DUP-W2' })).body.code).toBe('DUPLICATE_WARNING');
    expect((await send('warehouses', { name, code: 'dup-w1' }, false)).status).toBe(409);
    expect((await send('categories', { name: 'Nước uống', code: 'CAT-AUDIT1' })).status).toBe(201);
    expect((await send('categories', { name: 'NƯỚC   UỐNG', code: 'CAT-AUDIT2' }, false)).status).toBe(409);
  });
});
