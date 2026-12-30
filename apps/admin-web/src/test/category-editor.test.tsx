import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/Toast';
import { CategoryEditor } from '@/features/catalog/CategoryEditor';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const category = { id: 'demo', name: 'Nhà bếp', code: 'CAT-BEP' };
function setup(edit = false) {
  const onSaved = vi.fn();
  render(<QueryClientProvider client={new QueryClient()}>
    <ToastProvider>
      <CategoryEditor category={edit ? category : undefined} onCancel={vi.fn()} onSaved={onSaved} />
    </ToastProvider>
  </QueryClientProvider>);
  return onSaved;
}

it('validates input before creating and returning the new category', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({ success: true, data: category });
  const done = setup();
  const save = screen.getByText('Lưu danh mục');
  fireEvent.click(save);
  expect(post).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/Mã danh mục/), { target: { value: ' CAT-BEP ' } });
  fireEvent.change(screen.getByLabelText(/Tên danh mục/), { target: { value: 'Nhà bếp' } });
  fireEvent.click(save);
  await waitFor(() => expect(done).toHaveBeenCalledWith(category));
  expect(post).toHaveBeenCalledWith('/categories', { code: 'CAT-BEP', name: 'Nhà bếp' });
});

it('keeps the edit form open when a category conflicts', async () => {
  const patch = vi.spyOn(api, 'patch').mockRejectedValue(new ApiError(409, { code: 'CATALOG_DUPLICATE' }));
  const done = setup(true);
  fireEvent.click(screen.getByText('Lưu danh mục'));
  await screen.findByText('Mã hoặc tên danh mục đã tồn tại.');
  expect(patch).toHaveBeenCalledWith('/categories/demo', { code: 'CAT-BEP', name: 'Nhà bếp' });
  expect(done).not.toHaveBeenCalled();
});
