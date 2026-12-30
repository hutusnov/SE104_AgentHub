import { useState } from 'react';
import { Pencil, Plus, Power, PowerOff } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { allowed } from '@/auth/permissions';
import { Button } from '@/components/ui/Button';
import { Badge, Card, PageHeader } from '@/components/ui/Card';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Input } from '@/components/ui/Fields';
import { Overlay } from '@/components/ui/Overlay';
import { useToast } from '@/components/ui/Toast';
import { errorMessage } from '@/lib/api/errors';
import type { DealerTier } from '@/lib/api/types';
import { formatNumber, formatVnd } from '@/lib/format';
import { useDealerTiers, useSaveTier, useToggleTierActive } from './api';

export default function DealerTiersPage() {
  const { user } = useAuth();
  const toast = useToast();
  const [includeInactive, setIncludeInactive] = useState(false);
  const [editing, setEditing] = useState<DealerTier | 'new' | null>(null);
  const { data, isLoading, error } = useDealerTiers(includeInactive);
  const writable = allowed(user, 'catalog.write');

  const columns: Column<DealerTier>[] = [
    { key: 'name', header: 'Tên loại', cell: (t) => <span className="font-medium">{t.name}</span> },
    { key: 'maxDebt', header: 'Hạn mức nợ tối đa', align: 'right', cell: (t) => <span className="tabular">{formatVnd(t.maxDebt)}</span> },
    {
      key: 'status', header: 'Trạng thái',
      cell: (t) => <Badge tone={t.isActive ? 'success' : 'neutral'}>{t.isActive ? 'Hoạt động' : 'Vô hiệu'}</Badge>,
    },
    ...(writable ? [{
      key: 'actions' as const, header: '', align: 'right' as const,
      cell: (t: DealerTier) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="secondary" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(t)}>Sửa</Button>
          <ToggleTierActiveButton tier={t} onError={(e) => toast.error(errorMessage(e))} />
        </div>
      ),
    }] : []),
  ];

  return (
    <>
      <PageHeader
        title="Loại đại lý"
        description="QĐ1 – Quản lý danh mục loại đại lý và hạn mức nợ. QĐ3 áp dụng hạn mức theo từng loại khi duyệt phiếu xuất."
        actions={
          <div className="flex items-center gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-muted">
              <input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} />
              Hiện vô hiệu
            </label>
            {writable && <Button icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Thêm loại</Button>}
          </div>
        }
      />
      <Card>
        {error ? <p className="p-6 text-sm text-danger">{errorMessage(error)}</p> :
          <DataTable columns={columns} rows={data} loading={isLoading} rowKey={(t) => t.id} emptyTitle="Chưa có loại đại lý" />}
      </Card>
      {editing !== null && <TierForm tier={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ToggleTierActiveButton({ tier, onError }: { tier: DealerTier; onError: (e: unknown) => void }) {
  const toast = useToast();
  const toggle = useToggleTierActive(tier.id);
  return (
    <Button size="sm" variant="secondary" icon={tier.isActive ? <PowerOff className="size-3.5" /> : <Power className="size-3.5" />}
      loading={toggle.isPending}
      onClick={() => toggle.mutate(!tier.isActive, {
        onSuccess: () => toast.success(tier.isActive ? `Đã vô hiệu hóa "${tier.name}"` : `Đã kích hoạt lại "${tier.name}"`),
        onError,
      })}>
      {tier.isActive ? 'Vô hiệu' : 'Kích hoạt'}
    </Button>
  );
}

function TierForm({ tier, onClose }: { tier?: DealerTier; onClose: () => void }) {
  const toast = useToast();
  const save = useSaveTier(tier?.id);
  const [name, setName] = useState(tier?.name ?? '');
  const [maxDebt, setMaxDebt] = useState(tier ? String(tier.maxDebt) : '');
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setErr(null);
    if (!name.trim()) return setErr('Tên loại không được để trống.');
    const debt = Number(maxDebt);
    if (!maxDebt.trim() || !Number.isInteger(debt) || debt < 0) return setErr('Hạn mức nợ phải là số không âm.');
    try {
      const reduce = !!tier && debt < tier.maxDebt;
      if (reduce && !window.confirm('Giảm hạn mức có thể chặn duyệt đơn mới. Giữ nguyên nợ đã ghi nhận và tiếp tục?')) return;
      await save.mutateAsync({ name: name.trim(), maxDebt: debt, reduce });
      toast.success(tier ? 'Đã cập nhật loại đại lý.' : 'Đã thêm loại đại lý mới.');
      onClose();
    } catch (e) {
      setErr(errorMessage(e));
    }
  };

  return (
    <Overlay
      open
      onClose={onClose}
      title={tier ? `Sửa: ${tier.name}` : 'Thêm loại đại lý'}
      footer={<><Button variant="secondary" onClick={onClose}>Hủy</Button><Button loading={save.isPending} onClick={submit}>Lưu</Button></>}
    >
      <div className="space-y-4">
        {err && <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2.5 text-sm text-danger">{err}</p>}
        <Input label="Tên loại đại lý" required value={name} onChange={(e) => setName(e.target.value)} placeholder="VD: Loại 1" />
          <Input label="Hạn mức nợ tối đa (₫)" required type="number" min="0" value={maxDebt} onChange={(e) => setMaxDebt(e.target.value)} hint={`Nhập ${formatNumber(Number(maxDebt) || 0)} ₫`} />
      </div>
    </Overlay>
  );
}
