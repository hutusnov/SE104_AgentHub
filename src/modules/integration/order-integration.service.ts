import prisma from '../../config/prisma.js';
import { InvoiceService } from '../finance/invoice/invoice.service.js';
import { CreditService, CreditCheckResult } from '../finance/credit/credit.service.js';
import { NotFoundError, ValidationError } from '../../middleware/error.middleware.js';
import { Prisma } from '@prisma/client';

export class OrderIntegrationService {
  /**
   * P4 Integration Point: Kiểm tra hạn mức nợ trước khi duyệt đơn hàng (SalesOrder approval)
   */
  public static async verifyOrderCreditBeforeApproval(salesOrderId: string): Promise<CreditCheckResult> {
    const order = await prisma.salesOrder.findUnique({
      where: { id: salesOrderId },
    });

    if (!order) {
      throw new NotFoundError('Đơn hàng', salesOrderId);
    }

    return await CreditService.checkCreditLimit(order.dealerId, order.remainingAmount);
  }

  /**
   * P4 Integration Point: Giao hàng thành công -> Tự động sinh Hóa đơn & ghi nhận tăng công nợ
   */
  public static async processShipmentDeliveryToInvoice(params: {
    salesOrderId: string;
    invoiceNumber?: string;
    notes?: string;
    userId?: string;
  }, transaction?: Prisma.TransactionClient) {
    const issue = async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT "id" FROM "SalesOrder" WHERE "id" = ${params.salesOrderId} FOR UPDATE`;
      const order = await tx.salesOrder.findUnique({ where: { id: params.salesOrderId } });
      if (!order) throw new NotFoundError('Đơn hàng', params.salesOrderId);
      const invoice = await tx.invoice.findUnique({ where: { salesOrderId: order.id } });
      if (invoice) {
        // Subsequent payments can change paidAmount, but never the owner or original total.
        if (invoice.dealerId !== order.dealerId || invoice.totalAmount !== order.totalAmount || invoice.status === 'CANCELLED') {
          throw new ValidationError('Hóa đơn đã lưu không khớp với đơn hàng. Cần đối chiếu trước khi giao.');
        }
        return { alreadyExists: true, invoice };
      }

      const result = await InvoiceService.issueInTransaction(tx, {
        dealerId: order.dealerId,
        salesOrderId: order.id,
        totalAmount: order.totalAmount,
        paidAmount: order.paidAmount,
        issueDate: order.issueDate,
        invoiceNumber: params.invoiceNumber,
        notes: params.notes || `Xuất hóa đơn tự động từ đơn hàng ${order.orderNumber}`,
      }, params.userId);
      return { alreadyExists: false, ...result };
    };
    return transaction ? issue(transaction) : prisma.$transaction(issue);
  }
}
