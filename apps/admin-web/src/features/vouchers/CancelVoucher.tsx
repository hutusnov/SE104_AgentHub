import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import { errorMessage } from '@/lib/api/errors';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';

export function CancelVoucher({ path, code, effect }: { path: string; code: string; effect: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const cancel = useMutation({
    mutationFn: (reason: string) => api.post(path + '/cancel', { reason }),
    onSuccess: () => { toast.success('Đã hủy ' + code); void qc.invalidateQueries(); },
    onError: e => toast.error(errorMessage(e)),
  });
  return <span onClick={e => e.stopPropagation()}>
    <Button variant="secondary" size="sm" loading={cancel.isPending} onClick={() => {
      const reason = window.prompt(`Hủy ${code}? ${effect}\nNhập lý do hủy (tối đa 500 ký tự)`)?.trim();
      if (reason) cancel.mutate(reason);
    }}>Hủy phiếu</Button>
  </span>;
}
