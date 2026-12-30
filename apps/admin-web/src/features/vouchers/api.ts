import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import type { CatalogCategory, CatalogProduct, CatalogUnit, Product, PurchaseReceipt, SalesVoucher, VoucherLine, Warehouse } from '@/lib/api/types';

function mapLine(l: any): VoucherLine {
  return {
    skuId: l.skuId ?? l.id,
    productName: l.sku?.product?.name ?? l.productName ?? l.skuId ?? '',
    unit: l.sku?.unit ?? l.unit ?? '',
    quantity: l.quantity,
    unitPrice: l.unitCost ?? l.unitPrice ?? 0,
    amount: l.amount ?? 0,
  };
}

function mapReceipt(r: any): PurchaseReceipt {
  const lines: VoucherLine[] = (r.lines ?? []).map(mapLine);
  return {
    id: r.id,
    code: r.receiptNumber ?? r.id.slice(-8).toUpperCase(),
    date: r.receivedAt ?? r.createdAt ?? '',
    total: lines.reduce((s, l) => s + l.amount, 0),
    createdBy: r.createdById ?? '',
    warehouseId: r.warehouseId ?? '',
    warehouseName: r.warehouse?.name,
    lines,
  };
}

function mapOrder(o: any): SalesVoucher {
  const lines: VoucherLine[] = (o.items ?? o.lines ?? []).map((item: any) => ({
    skuId: item.skuId ?? item.productId ?? '',
    productName: item.sku?.product?.name ?? item.productName ?? item.skuId ?? '',
    unit: item.unit ?? item.sku?.unit ?? '',
    quantity: item.quantity,
    unitPrice: item.unitPrice ?? item.unitCost ?? 0,
    amount: item.amount ?? 0,
  }));
  const total = o.totalAmount ?? o.total ?? lines.reduce((s, l) => s + l.amount, 0);
  return {
    id: o.id,
    code: o.orderNumber ?? o.code ?? o.id.slice(-8).toUpperCase(),
    date: o.issueDate ?? o.createdAt ?? '',
    dealerId: o.dealerId ?? '',
    dealerName: o.dealer?.name ?? o.dealerId ?? '',
    total,
    status: o.status ?? 'PENDING_APPROVAL',
    paid: o.paidAmount ?? o.paid ?? 0,
    remaining: o.remainingAmount ?? (total - (o.paidAmount ?? o.paid ?? 0)),
    shipmentId: o.shipments?.[0]?.id ?? o.shipmentId,
    shipmentStatus: o.shipments?.[0]?.status ?? o.shipmentStatus,
    lines,
  };
}

export const useProducts = () =>
  useQuery({
    queryKey: ['fulfillment-products'],
    queryFn: async () => (await api.get<Product[]>('/fulfillment/products')).data,
  });

export const useWarehouses = () =>
  useQuery({
    queryKey: ['warehouses'],
    staleTime: 5 * 60_000,
    queryFn: async () => (await api.get<Warehouse[]>('/warehouses')).data,
  });

export const usePurchaseReceipts = (page: number) =>
  useQuery({
    queryKey: ['purchase-receipts', page],
    queryFn: async () => {
      const res = await api.get<any[]>('/purchase-receipts', { page, limit: 10 });
      return { items: res.data.map(mapReceipt), pagination: res.pagination };
    },
    placeholderData: keepPreviousData,
  });

export const useSalesVouchers = (page: number) =>
  useQuery({
    queryKey: ['sales-vouchers', page],
    queryFn: async () => {
      const res = await api.get<any[]>('/sales-vouchers', { page, limit: 10 });
      return { items: res.data.map(mapOrder), pagination: res.pagination };
    },
    placeholderData: keepPreviousData,
  });

export function useCreatePurchaseReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { requestId: string; warehouseId: string; receivedAt?: string; lines: Array<{ skuId: string; quantity: number; unitCost: number }> }) => {
      const raw = await api.post<any>('/purchase-receipts', body);
      return mapReceipt(raw.data);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['purchase-receipts'] });
      qc.invalidateQueries({ queryKey: ['fulfillment-products'] });
    },
  });
}

export function useApproveSalesOrder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (orderId: string) => {
      const raw = await api.post<any>(`/sales-orders/${orderId}/approve`, {});
      return mapOrder(raw.data);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales-vouchers'] });
      qc.invalidateQueries({ queryKey: ['fulfillment-products'] });
    },
  });
}

export function useDispatchShipment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (shipmentId: string) => (await api.post<any>(`/shipments/${shipmentId}/dispatch`, {})).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sales-vouchers'] });
      qc.invalidateQueries({ queryKey: ['fulfillment-products'] });
    },
  });
}

export function useDeliverShipment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (shipmentId: string) => (await api.post<any>(`/shipments/${shipmentId}/deliver`, {})).data,
    onSuccess: () => {
      for (const k of ['sales-vouchers', 'invoices', 'dealers', 'reports', 'fulfillment-products']) {
        qc.invalidateQueries({ queryKey: [k] });
      }
    },
  });
}

export const useCategories = () =>
  useQuery({ queryKey: ['categories'], staleTime: 5 * 60_000, queryFn: async () => (await api.get<CatalogCategory[]>('/categories')).data });

export const useCatalogProducts = (includeInactive = false) =>
  useQuery({
    queryKey: ['catalog-products', includeInactive],
    queryFn: async () => {
      const list = (await api.get<CatalogProduct[]>('/products', { limit: 100 })).data;
      return includeInactive ? list : list.filter((p) => p.isActive);
    },
  });

export const useCatalogUnits = (includeInactive = false) =>
  useQuery({
    queryKey: ['catalog-units', includeInactive],
    queryFn: async () => {
      const list = (await api.get<CatalogUnit[]>('/units', { limit: 100 })).data;
      return includeInactive ? list : list.filter((u) => u.isActive);
    },
  });

export const useReturns = (page: number) =>
  useQuery({
    queryKey: ['returns', page],
    queryFn: async () => {
      const res = await api.get<any[]>('/returns', { page, limit: 10 });
      return { items: (res.data as any[]).map(mapReturn), pagination: res.pagination };
    },
    placeholderData: keepPreviousData,
  });

function mapReturn(r: any) {
  const items = (r.items ?? []).map((i: any) => ({
    id: i.id,
    productName: i.sku?.product?.name ?? i.skuId ?? '',
    unit: i.sku?.unit ?? '',
    quantity: i.shippedQuantity ?? i.quantity ?? 0,
    amount: (i.shippedQuantity ?? i.quantity ?? 0) * (i.sku?.price?.exportPrice ?? 0),
  }));
  return {
    id: r.id,
    returnNumber: r.returnNumber ?? r.id.slice(-8).toUpperCase(),
    status: r.status as string,
    createdAt: r.createdAt ?? '',
    dealerName: r.salesOrder?.dealer?.name ?? '',
    orderCode: r.salesOrder?.orderNumber ?? '',
    items,
  };
}

export function useApproveReturn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/returns/${id}/approve`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['returns'] }),
  });
}

export function useRejectReturn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/returns/${id}/reject`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['returns'] }),
  });
}

export function useReceiveReturn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post(`/returns/${id}/receive`, {}),
    onSuccess: () => {
      for (const k of ['returns', 'fulfillment-products', 'dealers']) {
        qc.invalidateQueries({ queryKey: [k] });
      }
    },
  });
}

export function useCreateSalesVoucher() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: { dealerId: string; warehouseId: string; paidAmount: number; issueDate?: string; items: Array<{ skuId: string; quantity: number }>; notes?: string }) => {
      const raw = await api.post<any>('/sales-vouchers', body);
      return mapOrder(raw.data);
    },
    onSuccess: () => {
      for (const k of ['sales-vouchers', 'fulfillment-products', 'dealers', 'invoices', 'reports']) {
        qc.invalidateQueries({ queryKey: [k] });
      }
    },
  });
}
