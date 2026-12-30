import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ROLE_LABELS } from '@/auth/permissions';
import { api } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { Button } from '@/components/ui/Button';
import { Card, PageHeader } from '@/components/ui/Card';

const roles = ['SALES', 'WAREHOUSE', 'ACCOUNTANT'] as const;
type Role = typeof roles[number];
type Staff = {
  id: string; fullName: string; email: string; role: Role;
  updatedAt: string; permissions: string[] | null;
};
type Directory = {
  users: Staff[];
  options: { key: string; label: string; defaults: Role[] }[];
};
const field = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900';

export default function StaffPage() {
  const list = useQuery({
    queryKey: ['staff'],
    queryFn: async () => (await api.get<Directory>('/staff')).data,
  });
  const [editing, setEditing] = useState<Staff>();
  const [role, setRole] = useState<Role>('SALES');
  const [custom, setCustom] = useState<string[]>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const options = list.data?.options ?? [];
  const grants = custom ?? options.filter(o => o.defaults.includes(role)).map(o => o.key);
  const requires: Record<string, string> = {
    'purchase.write': 'purchase-receipts', 'payments.write': 'payments', 'invoices.write': 'invoices',
  };

  function choose(person?: Staff) {
    setEditing(person);
    setRole(person?.role ?? 'SALES');
    setCustom(person?.permissions?.filter(key => options.some(o => o.key === key)));
    setMessage('');
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !options.length) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setMessage('');
    try {
      const access = { role, permissions: grants };
      if (editing) {
        await api.patch('/staff/' + editing.id, { ...access, updatedAt: editing.updatedAt });
      } else {
        await api.post('/staff', { ...access, email: data.get('email'), fullName: data.get('fullName'), password: data.get('password') });
      }
      form.reset();
      choose();
      setMessage(editing ? 'Đã cập nhật. Nhân viên cần đăng nhập lại.' : 'Đã tạo tài khoản nhân viên.');
      await list.refetch();
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setBusy(false); }
  }

  return <>
    <PageHeader title="Nhân viên & phân quyền" description="Chọn bộ phận để lấy quyền mặc định, sau đó điều chỉnh cho từng người." />
    {list.isError && <Button onClick={() => list.refetch()}>Không tải được danh sách · Thử lại</Button>}
    {list.isLoading && <p>Đang tải nhân viên…</p>}
    {list.data && <div className="grid items-start gap-5 xl:grid-cols-[1fr_2fr]">
      <Card>
        <div className="space-y-2 p-4">
          <Button disabled={busy} onClick={() => choose()}>+ Tạo nhân viên</Button>
          {list.data.users.map(u => <button key={u.id} disabled={busy} onClick={() => choose(u)}
            className={'block w-full rounded-xl border p-3 text-left hover:bg-slate-50 ' + (editing?.id === u.id ? 'border-teal-600' : 'border-slate-200')}>
            <strong>{u.fullName}</strong> · {ROLE_LABELS[u.role]}
            <span className="block break-all text-sm text-muted">{u.email}</span>
          </button>)}
        </div>
      </Card>
      <Card>
        <form key={editing?.id ?? 'new'} onSubmit={save} className="space-y-4 p-5 text-sm">
          <h2 className="text-lg font-semibold">{editing ? 'Phân quyền · ' + editing.fullName : 'Tạo tài khoản nội bộ'}</h2>
          <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
            {!editing && <>
              <label>Họ và tên<input className={field} name="fullName" required maxLength={120} /></label>
              <label>Email đăng nhập<input className={field} name="email" type="email" required /></label>
              <label>Mật khẩu (từ 8 ký tự, tối đa 72 byte)<input className={field} type="password" name="password" autoComplete="new-password" minLength={8} required /></label>
            </>}
            <label>Bộ phận<select className={field} value={role} onChange={e => { setRole(e.target.value as Role); setCustom(undefined); }}>
              {roles.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </select></label>
          </fieldset>
          <p className="text-muted">Các quyền xem cơ bản vẫn theo bộ phận. Đổi bộ phận sẽ nạp lại quyền mặc định. Quyền lập phiếu đi kèm quyền xem.</p>
          <button disabled={busy} type="button" className="font-semibold underline" onClick={() => setCustom(undefined)}>Khôi phục quyền mặc định</button>
          <fieldset disabled={busy} className="grid gap-2 sm:grid-cols-2">
            {options.map(o => <label key={o.key} className="flex items-center gap-2 rounded-lg border border-slate-200 p-3">
              <input type="checkbox" checked={grants.includes(o.key)} onChange={e => {
                const next = new Set(grants);
                if (e.target.checked) {
                  next.add(o.key);
                  if (requires[o.key]) next.add(requires[o.key]);
                } else {
                  next.delete(o.key);
                  for (const [write, read] of Object.entries(requires)) if (read === o.key) next.delete(write);
                }
                setCustom([...next]);
              }} />{o.label}
            </label>)}
          </fieldset>
          {message && <p role="status">{message}</p>}
          <Button type="submit" disabled={busy}>{busy ? 'Đang lưu…' : editing ? 'Lưu phân quyền' : 'Tạo tài khoản'}</Button>
        </form>
      </Card>
    </div>}
  </>;
}
