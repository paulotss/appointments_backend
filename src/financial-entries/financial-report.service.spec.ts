import {
  BillingBatchStatus,
  FinancialEntryStatus,
  FinancialEntryType,
  PayableKind,
  PayableStatus,
  PaymentMethod,
  Prisma,
} from '@prisma/client';
import { FinancialReportService } from './financial-report.service';

describe('FinancialReportService', () => {
  const prisma = {
    financialEntry: { findMany: jest.fn() },
    payable: { findMany: jest.fn() },
    $transaction: jest.fn(),
  };

  const service = new FinancialReportService(prisma as never);
  const decimal = (value: number) => new Prisma.Decimal(value);

  it('keeps a settled plan difference out of open receivables and uses explicit expense competence', async () => {
    const received = {
      id: 1,
      type: FinancialEntryType.health_plan,
      status: FinancialEntryStatus.partially_paid,
      grossAmount: decimal(120),
      discountAmount: decimal(0),
      surchargeAmount: decimal(0),
      amount: decimal(120),
      receivedAmount: decimal(80.12),
      paymentMethod: PaymentMethod.transfer,
      paidAt: new Date('2026-11-01T02:55:00Z'),
      dueDate: null,
      createdAt: new Date('2026-10-25T13:00:00Z'),
      billingBatch: {
        status: BillingBatchStatus.settled,
        billedAt: new Date('2026-10-25T13:00:00Z'),
      },
    };
    const pending = {
      ...received,
      id: 2,
      type: FinancialEntryType.benefit_subscription,
      status: FinancialEntryStatus.pending,
      dueDate: new Date('2026-11-05'),
      billingBatch: null,
      receivedAmount: decimal(0),
      paymentMethod: null,
      paidAt: null,
    };
    const payable = {
      id: 3,
      kind: PayableKind.service,
      amount: decimal(50),
      status: PayableStatus.pending,
      createdAt: new Date('2026-10-29T14:00:00Z'),
      competenceDate: new Date('2026-11-02'),
      dueDate: new Date('2026-11-20'),
      financialExit: null,
    };

    const legacyPayable = { ...payable, id: 4, competenceDate: null };
    prisma.$transaction.mockResolvedValue([
      [received, pending],
      [payable, legacyPayable],
    ]);
    const report = await service.getReport({
      from: '2026-10-01',
      to: '2026-11-30',
    });

    expect(report.receipts).toEqual([
      expect.objectContaining({
        id: 1,
        paid: '2026-10-31',
        received: 8012,
        balance: 0,
        settlementDifference: 3988,
      }),
      expect.objectContaining({
        id: 2,
        competence: '2026-11-05',
        received: 0,
        balance: 12000,
        settlementDifference: 0,
      }),
    ]);
    expect(report.expenses[0]).toMatchObject({
      competence: '2026-11-02',
      estimatedCompetence: false,
      balance: 5000,
    });
    expect(report.expenses[1]).toMatchObject({
      competence: '2026-10-29',
      estimatedCompetence: true,
      balance: 5000,
    });
  });
});
