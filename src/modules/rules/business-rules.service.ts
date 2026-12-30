import { z } from 'zod';
import prisma from '../../config/prisma.js';
import { BusinessRuleCodes } from '../../config/constants.js';
import { BusinessRuleViolationError, NotFoundError, ValidationError } from '../../middleware/error.middleware.js';

export interface QD1Config {
  maxDealersPerDistrict: number;
}

export interface QD3Config {
  exportPriceRatio: number;
}

export interface QD5Config {
  strictPaymentLessThanDebt: boolean;
}

export interface RuleUpdateActor {
  id: string;
  role?: string | null;
}

const qd1ConfigSchema = z.object({
  maxDealersPerDistrict: z.number().int().positive().max(2147483647),
}).strict();

const qd3ConfigSchema = z.object({
  exportPriceRatio: z.number().finite().positive(),
}).strict();

export class BusinessRulesService {
  public static invalidateCache(code: string) { this.cache.delete(code); }
  private static cache: Map<string, { value: unknown; expiresAt: number }> = new Map();
  private static readonly CACHE_TTL_MS = 60 * 1000;

  public static async getRuleConfig<T>(ruleCode: string): Promise<T> {
    const cached = this.cache.get(ruleCode);
    if (cached && cached.expiresAt > Date.now()) return cached.value as T;

    const rule = await prisma.businessRule.findUnique({ where: { code: ruleCode } });
    if (!rule) return this.getDefaultConfig(ruleCode) as T;

    try {
      const parsed = JSON.parse(rule.value) as T;
      this.cache.set(ruleCode, { value: parsed, expiresAt: Date.now() + this.CACHE_TTL_MS });
      return parsed;
    } catch {
      return this.getDefaultConfig(ruleCode) as T;
    }
  }

  public static async updateRuleConfig(
    ruleCode: string,
    newValue: unknown,
    actor: RuleUpdateActor | string,
    changeReason?: string,
  ) {
    const updatedBy = typeof actor === 'string' ? { id: actor, role: null } : actor;
    const qd1 = ruleCode === BusinessRuleCodes.QD1 ? qd1ConfigSchema.parse(newValue) : undefined;
    const qd3 = ruleCode === BusinessRuleCodes.QD3 ? qd3ConfigSchema.parse(newValue) : undefined;
    if (!qd1 && !qd3) throw new ValidationError('Chỉ được thay đổi số đại lý tối đa mỗi quận và tỷ lệ giá xuất');
    const newValueStr = JSON.stringify(newValue);

    const updated = await prisma.$transaction(async (tx) => {
      if (qd1 || qd3) {
        await tx.$executeRaw`UPDATE "CommercialCatalogGuard" SET "id" = 1 WHERE "id" = 1`;
      }
      if (qd1) {
        // Match admission's district-before-rule lock order.
        await tx.$queryRaw`SELECT "id" FROM "District" ORDER BY "id" FOR NO KEY UPDATE`;
        const counts = await tx.dealer.groupBy({ by: ['districtId'], _count: { _all: true } });
        const over = counts.find((row) => row._count._all > qd1.maxDealersPerDistrict);
        if (over) throw new BusinessRuleViolationError('QD1', 'Giới hạn mới thấp hơn số đại lý đang có trong quận', {
          districtId: over.districtId, count: over._count._all,
        });
        await tx.district.updateMany({ data: { maxDealers: qd1.maxDealersPerDistrict } });
      }

      const rule = await tx.businessRule.findUnique({ where: { code: ruleCode } });
      if (!rule) throw new NotFoundError('Business rule', ruleCode);

      return tx.businessRule.update({
        where: { code: ruleCode },
        data: {
          value: newValueStr,
          lastUpdatedById: updatedBy.id,
          lastUpdatedByRole: updatedBy.role ?? null,
          lastUpdateAction: 'UPDATE_BUSINESS_RULE',
          lastUpdateDetails: JSON.stringify({
            ruleCode,
            oldValue: this.safeParse(rule.value),
            newValue,
            changeReason: changeReason ?? null,
          }),
          lastUpdateReason: changeReason || 'Cập nhật theo QĐ7',
          lastUpdatedAt: new Date(),
        },
      });
    });

    this.cache.delete(ruleCode);
    return updated;
  }

  public static async getAllRules() {
    const rules = await prisma.businessRule.findMany({
      where: { code: { in: ['QD1', 'QD3'] } },
      include: {
        lastUpdatedBy: {
          select: { id: true, fullName: true, email: true, role: true },
        },
      },
    });

    return rules.map((rule) => ({
      ...rule,
      value: this.safeParse(rule.value),
      lastUpdateDetails: rule.lastUpdateDetails ? this.safeParse(rule.lastUpdateDetails) : null,
    }));
  }

  /** Finance reads the synchronized current attribute rather than a stale rule snapshot. */
  public static async getQD3DebtLimit(tier: string | { name: string; maxDebt: number }): Promise<number> {
    if (typeof tier !== 'string') return tier.maxDebt;

    const dealerTier = await prisma.dealerTier.findUnique({
      where: { name: tier },
      select: { maxDebt: true },
    });
    if (dealerTier) return dealerTier.maxDebt;

    if (tier.toLowerCase().includes('1')) return 10_000_000;
    if (tier.toLowerCase().includes('2')) return 5_000_000;
    return 10_000_000;
  }

  public static async getQD3ExportRatio(): Promise<number> {
    const config = await this.getRuleConfig<QD3Config>(BusinessRuleCodes.QD3);
    return config.exportPriceRatio ?? 1.02;
  }

  public static getDefaultConfig(ruleCode: string): QD1Config | QD3Config | QD5Config | Record<string, never> {
    switch (ruleCode) {
      case BusinessRuleCodes.QD1:
        return { maxDealersPerDistrict: 4 };
      case BusinessRuleCodes.QD3:
        return { exportPriceRatio: 1.02 };
      case BusinessRuleCodes.QD5:
        return { strictPaymentLessThanDebt: true };
      default:
        return {};
    }
  }

  private static safeParse(value: string): unknown {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
}
