import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { Card, PageHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Fields';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { Overlay } from '@/components/ui/Overlay';
import { useToast } from '@/components/ui/Toast';

type Draft = { id?: string; name: string; code: string };
type District = Required<Draft> & { isActive: boolean; maxDealers: number; _count: { dealers: number } };

export default function DistrictsPage() {
  const [draft, edit] = useState<Draft>();
  const [search, filter] = useState('');
  const toast = useToast();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['districts','manage'],
    queryFn: async () => (await api.get<District[]>('/districts', { includeInactive: 'true' })).data });
  const save = useMutation({
    mutationFn: ({ id, ...body }: Partial<Draft> & { isActive?: boolean }) =>
      id ? api.patch('/districts/' + id, body) : api.post('/districts', body),
    onSuccess: () => { edit(undefined); toast.success('Đã lưu quận'); void qc.invalidateQueries(); },
    onError: e => toast.error(errorMessage(e)),
  });
  const columns: Column<District>[] = [
    { key: 'code', header: 'Mã', cell: d => d.code },
    { key: 'name', header: 'Tên quận', cell: d => d.name },
    { key: 'count', header: 'Đại lý / tối đa', cell: d => d._count.dealers + ' / ' + d.maxDealers },
    { key: 'status', header: 'Tiếp nhận', cell: d => !d.isActive ? 'Vô hiệu' :
      d._count.dealers >= d.maxDealers ? 'Đã đủ' : 'Còn ' + (d.maxDealers - d._count.dealers) + ' chỗ' },
    { key: 'actions', header: '', cell: ({ id, name, code, isActive }) => <div className="flex gap-2">
      <Button size="sm" variant="secondary" onClick={() => edit({ id, name, code })}>Sửa</Button>
      <Button size="sm" variant="secondary" disabled={save.isPending} onClick={() => {
        if (!isActive || window.confirm('Ngừng tiếp nhận tại ' + name + '? Các đại lý hiện có vẫn được giữ.'))
          save.mutate({ id, isActive: !isActive });
      }}>{isActive ? 'Vô hiệu' : 'Kích hoạt'}</Button>
    </div> },
  ];
  return <>
    <PageHeader title="Quận" description="QĐ1 · Quản lý địa bàn tiếp nhận đại lý"
      actions={<Button onClick={() => edit({ code: '', name: '' })}>Thêm quận</Button>} />
    <Card>
      <div className="p-4"><Input label="Tìm theo mã hoặc tên" value={search} onChange={e => filter(e.target.value)} /></div>
      {list.error ? <p role="alert">{errorMessage(list.error)}</p> :
        <DataTable columns={columns} rowKey={d => d.id} loading={list.isLoading} emptyTitle="Không tìm thấy quận"
          rows={list.data?.filter(d => (d.code + ' ' + d.name).toLowerCase().includes(search.trim().toLowerCase()))} />}
    </Card>
    {draft && <Overlay open onClose={() => edit(undefined)} title={draft.id ? 'Sửa quận' : 'Thêm quận'}
      footer={<Button disabled={!draft.code.trim() || !draft.name.trim()} loading={save.isPending} onClick={() => save.mutate(draft)}>Lưu</Button>}>
      <Input label="Mã quận" maxLength={32} value={draft.code} onChange={e => edit({ ...draft, code: e.target.value })} />
      <Input label="Tên quận" maxLength={150} value={draft.name} onChange={e => edit({ ...draft, name: e.target.value })} />
    </Overlay>}
  </>;
}
