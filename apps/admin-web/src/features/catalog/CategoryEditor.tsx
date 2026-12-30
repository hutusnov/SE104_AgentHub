import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Fields';
import { useToast } from '@/components/ui/Toast';
import { ApiError, errorMessage } from '@/lib/api/errors';
import type { CatalogCategory } from '@/lib/api/types';
import { useSaveCategory } from './api';

interface Props {
  category?: CatalogCategory;
  onCancel: () => void;
  onSaved: (category: CatalogCategory) => void;
}

export function CategoryEditor({ category, onCancel, onSaved }: Props) {
  const [code, setCode] = useState(category?.code ?? '');
  const [name, setName] = useState(category?.name ?? '');
  const [error, setError] = useState('');
  const save = useSaveCategory();
  const toast = useToast();

  async function submit() {
    if (save.isPending) return;
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(code.trim())) {
      return setError('Mã gồm 1–50 ký tự chữ không dấu, số, dấu gạch ngang hoặc gạch dưới.');
    }
    if (!name.trim()) return setError('Vui lòng nhập tên danh mục.');
    setError('');
    try {
      const result = await save.mutateAsync({ id: category?.id, code: code.trim(), name: name.trim() });
      toast.success(category ? 'Đã cập nhật danh mục.' : 'Đã thêm danh mục.');
      onSaved(result);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? 'Mã hoặc tên danh mục đã tồn tại.' : errorMessage(e));
    }
  }

  return <div className="space-y-3 rounded-xl border border-line p-4">
    <h3 className="font-semibold">{category ? 'Sửa danh mục' : 'Thêm danh mục'}</h3>
    {category && <p className="text-sm text-muted">Tên mới sẽ hiển thị trên tất cả mặt hàng thuộc danh mục này.</p>}
    <Input label="Mã danh mục" required maxLength={50} value={code} onChange={e => setCode(e.target.value)} placeholder="VD: CAT-BEP" />
    <Input label="Tên danh mục" required maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="VD: Thiết bị nhà bếp" />
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <div className="flex justify-end gap-2">
      <Button variant="secondary" disabled={save.isPending} onClick={onCancel}>Hủy</Button>
      <Button loading={save.isPending} onClick={submit}>Lưu danh mục</Button>
    </div>
  </div>;
}
