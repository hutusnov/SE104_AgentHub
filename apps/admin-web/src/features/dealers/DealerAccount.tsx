import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, API_MODE } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import type { Dealer } from '@/lib/api/types';
import { Overlay } from '@/components/ui/Overlay';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Fields';
import { useToast } from '@/components/ui/Toast';

type Account = { id: string; email: string };

export function DealerAccount({ dealer }: { dealer: Dealer }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = `/dealers/${dealer.id}/account`;
  const accounts = useQuery({
    queryKey: ['dealer-account', dealer.id],
    queryFn: async () => (await api.get<Account[]>(path)).data,
    enabled: API_MODE === 'real' && dealer.status === 'ACTIVE',
  });
  if (API_MODE !== 'real') return null;
  if (dealer.status !== 'ACTIVE') return <span className="self-center text-sm text-muted">Đã khóa truy cập cổng đại lý</span>;
  if (accounts.isError) return <Button variant="secondary" onClick={() => accounts.refetch()}>Tải lại tài khoản</Button>;
  if (!accounts.data) return null;
  const reset = accounts.data.length > 0;
  const title = reset ? 'Đặt lại mật khẩu' : 'Cấp tài khoản';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get('password'));
    if (password.trim().length < 8 || new TextEncoder().encode(password).length > 72) {
      return setError('Mật khẩu cần ít nhất 8 ký tự và tối đa 72 byte.');
    }
    if (password !== form.get('confirm')) return setError('Mật khẩu xác nhận không khớp.');
    setBusy(true);
    try {
      if (reset) await api.patch(path + '/password', { userId: form.get('userId'), password });
      else await api.post(path, { email: String(form.get('email')).trim().toLowerCase(), password });
      setOpen(false);
      toast.success(title + ' thành công');
      await accounts.refetch();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Button variant="secondary" disabled={busy} onClick={() => { setError(''); setOpen(true); }}>{title}</Button>
    <Overlay open={open} onClose={() => !busy && setOpen(false)} title={title}
      description={dealer.code + ' · ' + dealer.name}>
      <form className="grid gap-4" onSubmit={submit}>
        {reset ? <label className="text-sm">Tài khoản đại lý
          <select className="mt-1 block w-full rounded-md border bg-transparent p-2" name="userId" required>
            {accounts.data.map(u => <option key={u.id} value={u.id}>{u.email}</option>)}
          </select>
        </label> : <Input label="Email đăng nhập" type="email" name="email" defaultValue={dealer.email || ''} required maxLength={254} autoComplete="off" />}
        <Input label={reset ? 'Mật khẩu mới' : 'Mật khẩu khởi tạo'} type="password" name="password" autoComplete="new-password" required minLength={8} />
        <Input label="Xác nhận mật khẩu" type="password" name="confirm" autoComplete="new-password" required />
        <p className="text-sm text-muted">Tối thiểu 8 ký tự. {reset ? 'Phiên đăng nhập cũ sẽ hết hiệu lực.' : 'Tài khoản chỉ có quyền truy cập đại lý này.'}</p>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>Hủy</Button>
          <Button type="submit" loading={busy}>{title}</Button>
        </div>
      </form>
    </Overlay>
  </>;
}
