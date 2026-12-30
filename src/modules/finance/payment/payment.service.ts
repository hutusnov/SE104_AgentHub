import prisma from '../../../config/prisma.js';
import { CreatePaymentInput, QueryPaymentInput } from './payment.schema.js';
import { AppError, BusinessRuleViolationError, NotFoundError, ValidationError } from '../../../middleware/error.middleware.js';
import { DebtTransactionType, InvoiceStatus } from '../../../config/constants.js';

type CurrentActor = { id: string; role?: string | null };

export class PaymentService {
  static async cancel(id: string, actor: CurrentActor, reason: string) {
    return prisma.$transaction(async tx => {
      const ref = await tx.payment.findUnique({ where: { id } });
      if (!ref) throw new NotFoundError('Phiếu thu', id);
      await tx.$queryRaw`SELECT id FROM "Dealer" WHERE id = ${ref.dealerId} FOR UPDATE`;
      const payment = await tx.payment.findUniqueOrThrow({ where: { id }, include: {
        dealer: { include: { tier: true } }, allocations: { include: { invoice: true } },
      } });
      if (payment.cancelledAt) throw new ValidationError('Phiếu thu đã hủy');
      const { dealer, dealerId, receiptNumber, amount } = payment;
      const previousBalance = dealer.currentDebt;
      const currentBalance = previousBalance + amount;
      const committed = (await tx.salesOrder.aggregate({ where: {
        dealerId, status: { in: ['APPROVED','PROCESSING','SHIPPED'] },
      }, _sum: { remainingAmount: true } }))._sum.remainingAmount ?? 0;
      if (currentBalance > 2147483647 || (committed && currentBalance + committed > dealer.tier.maxDebt))
        throw new ValidationError('Hoàn tác vượt hạn mức đã cam kết. Cần đối soát đơn đang xử lý');
      const entry = await tx.debtLedger.findFirst({ where: { dealerId, referenceType: 'PAYMENT', referenceId: id, creditAmount: amount } });
      if (!entry) throw new ValidationError('Không tìm thấy bút toán thu tiền tương ứng');
      for (const allocation of payment.allocations) {
        const { invoice } = allocation;
        const paidAmount = invoice.paidAmount - allocation.amount;
        if (invoice.dealerId !== dealerId || invoice.status === 'CANCELLED' || paidAmount < 0)
          throw new ValidationError('Phân bổ hóa đơn không còn hợp lệ');
        await tx.invoice.update({ where: { id: invoice.id }, data: {
          paidAmount, remainingAmount: { increment: allocation.amount },
          status: paidAmount ? InvoiceStatus.PARTIALLY_PAID : InvoiceStatus.UNPAID,
        } });
      }
      const now = new Date();
      const audit = { lastUpdatedById: actor.id, lastUpdatedByRole: actor.role, lastUpdatedAt: now,
        lastUpdateAction: 'CANCEL_PAYMENT', lastUpdateDetails: JSON.stringify({ receiptNumber, reason, previousBalance, currentBalance }) };
      await tx.dealer.update({ where: { id: dealerId }, data: { currentDebt: currentBalance, ...audit } });
      await tx.debtLedger.create({ data: { dealerId, transactionType: 'ADJUSTMENT', referenceType: 'PAYMENT_CANCEL',
        referenceId: id, referenceCode: receiptNumber, previousBalance, currentBalance, debitAmount: amount,
        notes: 'Hủy phiếu thu ' + receiptNumber + ' – ' + reason, createdAt: new Date(Math.max(+now, +payment.paymentDate)) } });
      return tx.payment.update({ where: { id }, data: { cancelledAt: now, cancelReason: reason, ...audit } });
    });
  }

  /**
   * Tạo phiếu thu tiền (BM5) và kiểm tra quy định QĐ5 (Số tiền thu không vượt quá số nợ)
   */
  public static async createPayment(data: CreatePaymentInput, collectedBy?: CurrentActor | string | null) {
    const actor = typeof collectedBy === 'string' ? { id: collectedBy, role: null } : collectedBy;
    const result = await prisma.$transaction(async (tx) => {
      if (data.requestId) {
        const requestId = data.requestId.toLowerCase();
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${requestId}, 5))`;
        if (await tx.payment.findUnique({ where: { requestId } })) {
          throw new AppError('Phiếu thu này đã được ghi nhận. Hãy kiểm tra danh sách phiếu.', 409, 'DUPLICATE_PAYMENT');
        }
      }
      // Serialize all receipts for this dealer before checking the current debt.
      await tx.$queryRaw`SELECT "id" FROM "Dealer" WHERE "id" = ${data.dealerId} FOR UPDATE`;
      const freshDealer = await tx.dealer.findUnique({
        where: { id: data.dealerId },
      });

      if (!freshDealer) {
        throw new NotFoundError('Đại lý', data.dealerId);
      }

      if (freshDealer.status !== 'ACTIVE') throw new ValidationError('Đại lý không hoạt động');
      if (data.amount > freshDealer.currentDebt) {
        throw new BusinessRuleViolationError(
          'QD5',
          `Số tiền thu vượt quá số tiền nợ hiện tại (${freshDealer.currentDebt.toLocaleString('vi-VN')} đ).`,
          { currentDebt: freshDealer.currentDebt, requestedAmount: data.amount }
        );
      }

      // Sinh mã phiếu thu (PT-YYYYMMDD-XXXX)
      const receiptNumber = data.receiptNumber || (await this.generateReceiptNumber(tx));
      const paymentDate = data.paymentDate ? new Date(data.paymentDate) : new Date();

      // Tạo bản ghi Payment
      const payment = await tx.payment.create({
        data: {
          lastUpdatedById: actor?.id ?? null,
          lastUpdatedByRole: actor?.role ?? null,
          lastUpdateAction: 'CREATE_PAYMENT',
          lastUpdateDetails: JSON.stringify({ dealerId: data.dealerId, amount: data.amount }),
          lastUpdatedAt: new Date(),
          requestId: data.requestId,
          receiptNumber,
          dealerId: data.dealerId,
          amount: data.amount,
          paymentDate,
          paymentMethod: data.paymentMethod,
          notes: data.notes || `Thu tiền theo BM5 - Phiếu thu ${receiptNumber}`,
          collectorId: actor?.id ?? null,
        },
      });

      // Phân bổ thanh toán cho các hóa đơn chưa thanh toán theo FIFO (hóa đơn cũ nhất trước)
      const unpaidInvoices = await tx.invoice.findMany({
        where: {
          dealerId: data.dealerId,
          status: { in: [InvoiceStatus.UNPAID, InvoiceStatus.PARTIALLY_PAID] },
        },
        orderBy: [{ issueDate: 'asc' }, { id: 'asc' }],
      });

      let remainingPayment = data.amount;
      const allocations: any[] = [];

      for (const invoice of unpaidInvoices) {
        if (remainingPayment <= 0) break;

        const payableAmount = invoice.remainingAmount;
        const allocationAmount = Math.min(remainingPayment, payableAmount);

        const newPaidAmount = invoice.paidAmount + allocationAmount;
        const newRemainingAmount = invoice.remainingAmount - allocationAmount;
        const newStatus = newRemainingAmount === 0 ? InvoiceStatus.PAID : InvoiceStatus.PARTIALLY_PAID;

        // Cập nhật hóa đơn
        await tx.invoice.update({
          where: { id: invoice.id },
          data: {
            paidAmount: newPaidAmount,
            remainingAmount: newRemainingAmount,
            status: newStatus,
          },
        });

        // Tạo bản ghi phân bổ
        const allocation = await tx.paymentInvoiceAllocation.create({
          data: {
            paymentId: payment.id,
            invoiceId: invoice.id,
            amount: allocationAmount,
          },
        });

        allocations.push({
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          allocatedAmount: allocationAmount,
          invoiceRemaining: newRemainingAmount,
          invoiceStatus: newStatus,
        });

        remainingPayment -= allocationAmount;
      }

      // Cập nhật nợ đại lý
      const previousBalance = freshDealer.currentDebt;
      const currentBalance = previousBalance - data.amount;

      const updatedDealer = await tx.dealer.update({
        where: { id: data.dealerId },
        data: {
          currentDebt: currentBalance,
          lastUpdatedById: actor?.id ?? null,
          lastUpdatedByRole: actor?.role ?? null,
          lastUpdateAction: 'CREATE_PAYMENT',
          lastUpdateDetails: JSON.stringify({ receiptNumber, previousDebt: previousBalance, currentDebt: currentBalance }),
          lastUpdatedAt: new Date(),
        },
      });

      // Ghi vào sổ cái công nợ (DebtLedger)
      const ledgerEntry = await tx.debtLedger.create({
        data: {
          dealerId: data.dealerId,
          transactionType: DebtTransactionType.PAYMENT,
          referenceType: 'PAYMENT',
          referenceId: payment.id,
          referenceCode: receiptNumber,
          debitAmount: 0,
          creditAmount: data.amount,
          previousBalance,
          currentBalance,
          notes: data.notes || `Thu tiền theo phiếu thu ${receiptNumber}`,
          createdAt: paymentDate,
        },
      });

      return {
        payment,
        allocations,
        previousDebt: previousBalance,
        currentDebt: currentBalance,
        ledgerEntry,
        dealer: {
          id: updatedDealer.id,
          code: updatedDealer.code,
          name: updatedDealer.name,
          phone: updatedDealer.phone,
          address: updatedDealer.address,
          email: updatedDealer.email,
        },
      };
    });

    return result;
  }

  public static async getPayments(query: QueryPaymentInput) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where: any = {};
    if (query.dealerId) where.dealerId = query.dealerId;
    if (query.startDate || query.endDate) {
      where.paymentDate = {};
      if (query.startDate) where.paymentDate.gte = new Date(query.startDate);
      if (query.endDate) where.paymentDate.lte = new Date(query.endDate);
    }

    const [total, items] = await Promise.all([
      prisma.payment.count({ where }),
      prisma.payment.findMany({
        where,
        skip,
        take: limit,
        orderBy: { paymentDate: 'desc' },
        include: {
          dealer: {
            select: {
              id: true,
              code: true,
              name: true,
              phone: true,
              address: true,
              email: true,
              district: { select: { name: true } },
              tier: { select: { name: true } },
            },
          },
          collector: {
            select: {
              id: true,
              fullName: true,
              email: true,
              role: true,
            },
          },
          allocations: {
            include: {
              invoice: {
                select: {
                  id: true,
                  invoiceNumber: true,
                  totalAmount: true,
                  status: true,
                },
              },
            },
          },
        },
      }),
    ]);

    return {
      items,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  public static async getPaymentById(id: string) {
    const payment = await prisma.payment.findUnique({
      where: { id },
      include: {
        dealer: {
          include: {
            district: true,
            tier: true,
          },
        },
        collector: {
          select: {
            id: true,
            fullName: true,
            email: true,
            role: true,
          },
        },
        allocations: {
          include: {
            invoice: true,
          },
        },
      },
    });

    if (!payment) {
      throw new NotFoundError('Phiếu thu', id);
    }

    return payment;
  }

  private static async generateReceiptNumber(tx: any): Promise<string> {
    const today = new Date();
    const dateStr = today.toISOString().slice(0, 10).replace(/-/g, '');
    const prefix = `PT-${dateStr}-`;

    // Different dealers can issue documents with the same daily prefix concurrently.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${prefix}, 0))`;
    const count = await tx.payment.count({
      where: {
        receiptNumber: { startsWith: prefix },
      },
    });

    const sequence = (count + 1).toString().padStart(4, '0');
    return `${prefix}${sequence}`;
  }
}

