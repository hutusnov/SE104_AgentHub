import { useState } from 'react';
import { CheckCircle, Package, XCircle } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/Button';
import { Card, PageHeader } from '@/components/ui/Card';
import { DataTable, Pagination, type Column } from '@/components/ui/DataTable';
import { Overlay } from '@/components/ui/Overlay';
import { useToast } from '@/components/ui/Toast';
import { errorMessage } from '@/lib/api/errors';
import { formatDate, formatVnd } from '@/lib/format';
import { useApproveReturn, useRejectReturn, useReceiveReturn, useReturns } from './api';

type ReturnItem = { id: string; productName: string; unit: string; quantity: number; amount: number };
type ReturnRow = { id: string; returnNumber: string; status: string; createdAt: string; dealerName: string; orderCode: string; items: ReturnItem[] };

const STATUS_LABEL: Record<string, string> = {
  REQUESTED: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  REJECTED: 'Từ chối',
  RECEIVED: 'Đã nhập kho',
};

const STATUS_COLOR: Record<string, string> = {
  REQUESTED: 'text-warning',
  APPROVED: 'text-brand',
  REJECTED: 'text-danger',
  RECEIVED: 'text-success',
};

/** BM6 – Hoàn trả hàng. Admin/Sales duyệt hoặc từ chối; Warehouse nhập kho lại. */
export default function ReturnsPage() {
  const { user } = useAuth();
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<ReturnRow | null>(null);
  const { data, isLoading, error } = useReturns(page);
  const approve = useApproveReturn();
  const reject = useRejectReturn();
  const receive = useReceiveReturn();

  const canApprove = user?.role === 'ADMIN' || user?.role === 'SALES';
  const canReceive = user?.role === 'ADMIN' || user?.role === 'WAREHOUSE';

  const columns: Column<ReturnRow>[] = [
    { key: 'returnNumber', header: 'Số phiếu', cell: (r) => <span className="font-mono text-xs font-semibold">{r.returnNumber}</span> },
    { key: 'createdAt', header: 'Ngày yêu cầu', cell: (r) => formatDate(r.createdAt) },
    { key: 'dealerName', header: 'Đại lý', cell: (r) => <span className="font-medium">{r.dealerName}</span> },
    { key: 'orderCode', header: 'Phiếu xuất gốc', cell: (r) => <span className="font-mono text-xs">{r.orderCode}</span> },
    { key: 'status', header: 'Trạng thái', cell: (r) => <span className={`text-xs font-medium ${STATUS_COLOR[r.status] ?? ''}`}>{STATUS_LABEL[r.status] ?? r.status}</span> },
    {
      key: 'actions', header: '', align: 'right',
      cell: (r) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          {r.status === 'REQUESTED' && canApprove && (
            <>
              <Button size="sm" variant="secondary" icon={<CheckCircle className="size-3.5" />}
                loading={approve.isPending && approve.variables === r.id}
                onClick={() => approve.mutate(r.id, {
                  onSuccess: () => toast.success(`Đã duyệt phiếu hoàn trả ${r.returnNumber}`),
                  onError: (e) => toast.error(errorMessage(e)),
                })}>
                Duyệt
              </Button>
              <Button size="sm" variant="danger" icon={<XCircle className="size-3.5" />}
                loading={reject.isPending && reject.variables === r.id}
                onClick={() => reject.mutate(r.id, {
                  onSuccess: () => toast.success(`Đã từ chối phiếu hoàn trả ${r.returnNumber}`),
                  onError: (e) => toast.error(errorMessage(e)),
                })}>
                Từ chối
              </Button>
            </>
          )}
          {r.status === 'APPROVED' && canReceive && (
            <Button size="sm" variant="secondary" icon={<Package className="size-3.5" />}
              loading={receive.isPending && receive.variables === r.id}
              onClick={() => receive.mutate(r.id, {
                onSuccess: () => toast.success(`Đã nhập kho phiếu hoàn trả ${r.returnNumber}`),
                onError: (e) => toast.error(errorMessage(e)),
              })}>
              Nhập kho lại
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Hoàn trả hàng"
        description="BM6 – Yêu cầu hoàn trả từ đại lý. Admin/Sales duyệt hoặc từ chối; Thủ kho nhập kho lại."
      />
      <Card>
        {error
          ? <p className="p-6 text-sm text-danger">{errorMessage(error)}</p>
          : <DataTable columns={columns} rows={data?.items} loading={isLoading} rowKey={(r) => r.id} onRowClick={setSelected} emptyTitle="Chưa có yêu cầu hoàn trả" />}
        <Pagination info={data?.pagination} onPage={setPage} />
      </Card>

      {selected && (
        <Overlay
          open
          onClose={() => setSelected(null)}
          title={`Phiếu hoàn trả ${selected.returnNumber}`}
          description={`${selected.dealerName} · Phiếu xuất ${selected.orderCode} · ${formatDate(selected.createdAt)}`}
        >
          <div className="space-y-3">
            <p className="text-sm"><span className="text-muted">Trạng thái: </span><span className={`font-medium ${STATUS_COLOR[selected.status] ?? ''}`}>{STATUS_LABEL[selected.status] ?? selected.status}</span></p>
            <table className="w-full text-sm">
              <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="pb-2">Mặt hàng</th><th className="pb-2 text-right">ĐVT</th><th className="pb-2 text-right">SL</th></tr></thead>
              <tbody>
                {selected.items.map((i) => (
                  <tr key={i.id} className="border-b border-line/50">
                    <td className="py-2">{i.productName}</td>
                    <td className="py-2 text-right text-muted">{i.unit}</td>
                    <td className="py-2 text-right font-semibold">{i.quantity}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Overlay>
      )}
    </>
  );
}
