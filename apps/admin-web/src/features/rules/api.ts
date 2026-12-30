import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import type { BusinessRule } from '@/lib/api/types';

export const useRules = () => useQuery({ queryKey: ['rules'], queryFn: async () => (await api.get<BusinessRule[]>('/business-rules')).data });

export function useUpdateRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (p: { code: string; value: Record<string, unknown>; changeReason?: string }) =>
      (await api.patch<BusinessRule>(`/business-rules/${p.code}`, {
        value: p.value,
        changeReason: p.changeReason,
      })).data,
    onSuccess: () => {
      qc.invalidateQueries();
      qc.invalidateQueries({ queryKey: ['tiers'] });
    },
  });
}
