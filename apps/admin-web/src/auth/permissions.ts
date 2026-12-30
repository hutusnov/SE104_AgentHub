import type { UserRole } from '@/lib/api/types';

export const ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: 'Quản trị viên',
  SALES: 'Kinh doanh',
  WAREHOUSE: 'Thủ kho',
  ACCOUNTANT: 'Kế toán',
  DEALER: 'Đại lý',
};

export type Feature =
  | 'staff'
  | 'reports'
  | 'orders.write'
  | 'orders.cancel'
  | 'orders.approve'
  | 'purchase.write'
  | 'shipments.dispatch'
  | 'shipments.deliver'
  | 'dashboard'
  | 'dealers'
  | 'dealers.write'
  | 'products'
  | 'purchase-receipts'
  | 'sales-vouchers'
  | 'payments'
  | 'payments.write'
  | 'invoices'
  | 'reports.sales'
  | 'reports.debt'
  | 'rules'
  | 'rules.write'
  | 'catalog'
  | 'catalog.write';

/** Ma trận quyền giao diện — backend vẫn là nơi kiểm tra quyền thật sự. */
const MATRIX: Record<Feature, UserRole[]> = {
  staff: ['ADMIN'],
  reports: ['ADMIN', 'SALES', 'ACCOUNTANT'],
  'orders.write': ['ADMIN', 'SALES'],
  'orders.cancel': ['ADMIN', 'SALES'],
  'orders.approve': ['ADMIN', 'SALES'],
  'purchase.write': ['ADMIN', 'WAREHOUSE'],
  'shipments.dispatch': ['ADMIN', 'WAREHOUSE'],
  'shipments.deliver': ['ADMIN', 'WAREHOUSE'],
  dashboard: ['ADMIN', 'SALES', 'WAREHOUSE', 'ACCOUNTANT'],
  dealers: ['ADMIN', 'SALES', 'WAREHOUSE', 'ACCOUNTANT'],
  'dealers.write': ['ADMIN', 'SALES'],
  products: ['ADMIN', 'SALES', 'WAREHOUSE'],
  'purchase-receipts': ['ADMIN', 'WAREHOUSE', 'ACCOUNTANT'],
  'sales-vouchers': ['ADMIN', 'SALES', 'WAREHOUSE', 'ACCOUNTANT'],
  payments: ['ADMIN', 'ACCOUNTANT', 'SALES'],
  'payments.write': ['ADMIN', 'ACCOUNTANT'],
  invoices: ['ADMIN', 'ACCOUNTANT', 'SALES'],
  'reports.sales': ['ADMIN', 'ACCOUNTANT', 'SALES'],
  'reports.debt': ['ADMIN', 'ACCOUNTANT'],
  rules: ['ADMIN', 'SALES', 'WAREHOUSE', 'ACCOUNTANT'],
  'rules.write': ['ADMIN'],
  catalog: ['ADMIN', 'SALES', 'WAREHOUSE', 'ACCOUNTANT'],
  'catalog.write': ['ADMIN'],
};

export const can = (role: UserRole | undefined, feature: Feature) => !!role && MATRIX[feature].includes(role);
const customizable: Feature[] = [
  'orders.write', 'orders.approve', 'orders.cancel', 'purchase.write', 'purchase-receipts',
  'shipments.dispatch', 'shipments.deliver', 'payments', 'payments.write',
  'invoices', 'reports.sales', 'reports.debt', 'dealers.write',
];

export function allowed(user: { role: UserRole; permissions?: string[] | null } | null | undefined, feature: Feature): boolean {
  if (feature === 'reports') return allowed(user, 'reports.sales') || allowed(user, 'reports.debt');
  if (user?.permissions && customizable.includes(feature)) return user.permissions.includes(feature);
  return can(user?.role, feature);
}

export const isInternalRole = (role: UserRole) => role !== 'DEALER';
