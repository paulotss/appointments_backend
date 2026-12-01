import { BadRequestException, Injectable } from '@nestjs/common';
import {
  BillingBatchStatus,
  FinancialEntryStatus,
  PayableStatus,
  Prisma,
} from '@prisma/client';
import {
  endOfDaySaoPaulo,
  startOfDaySaoPaulo,
  todayYmdSaoPaulo,
} from '../common/datetime/sao-paulo-day-bounds';
import { moneyToCents } from '../finance/money';
import { PrismaService } from '../prisma/prisma.service';
import { FinancialReportDto } from './dto/financial-report.dto';

const toCents = (value: Prisma.Decimal) => moneyToCents(value.toNumber());
const dateOnly = (value: Date | null) =>
  value?.toISOString().slice(0, 10) ?? null;

@Injectable()
export class FinancialReportService {
  constructor(private readonly prisma: PrismaService) {}

  async getReport(query: FinancialReportDto) {
    const { from, to, origin, paymentMethod } = query;
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (days < 0 || days > 365) {
      throw new BadRequestException('Selecione um período de até 366 dias.');
    }

    const dayMs = 86_400_000;
    const previousFrom = new Date(Date.parse(from) - (days + 1) * dayMs)
      .toISOString()
      .slice(0, 10);
    const previousTo = new Date(Date.parse(from) - dayMs)
      .toISOString()
      .slice(0, 10);
    const range = { gte: startOfDaySaoPaulo(from), lte: endOfDaySaoPaulo(to) };
    const cashRange = { ...range, gte: startOfDaySaoPaulo(previousFrom) };
    const today = todayYmdSaoPaulo();
    const [entries, payables] = await this.prisma.$transaction(
      [
        this.prisma.financialEntry.findMany({
          where: {
            status: { not: FinancialEntryStatus.cancelled },
            type: origin,
            paymentMethod,
            OR: [
              { createdAt: range },
              { paidAt: cashRange },
              { clinicalAppointment: { scheduledAt: range } },
              {
                status: {
                  in: [
                    FinancialEntryStatus.pending,
                    FinancialEntryStatus.partially_paid,
                  ],
                },
              },
              { dueDate: { gte: new Date(from), lte: new Date(to) } },
            ],
          },
          select: {
            id: true,
            type: true,
            status: true,
            grossAmount: true,
            discountAmount: true,
            surchargeAmount: true,
            amount: true,
            receivedAmount: true,
            paymentMethod: true,
            paidAt: true,
            dueDate: true,
            createdAt: true,
            clinicalAppointment: { select: { scheduledAt: true } },
            billingBatch: { select: { status: true, billedAt: true } },
          },
          orderBy: { id: 'asc' },
        }),
        this.prisma.payable.findMany({
          where: {
            status: { not: PayableStatus.cancelled },
            ...(paymentMethod ? { financialExit: { paymentMethod } } : {}),
            OR: [
              { createdAt: range },
              { competenceDate: { gte: new Date(from), lte: new Date(to) } },
              { status: PayableStatus.pending },
              { financialExit: { paidAt: cashRange } },
            ],
          },
          select: {
            id: true,
            kind: true,
            amount: true,
            status: true,
            createdAt: true,
            dueDate: true,
            competenceDate: true,
            financialExit: {
              select: { amount: true, paidAt: true, paymentMethod: true },
            },
          },
          orderBy: { id: 'asc' },
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    const inPeriod = (day: string | null): day is string =>
      day !== null && day >= from && day <= to;
    const receipts = entries.map((entry) => {
      const settled = entry.billingBatch?.status === BillingBatchStatus.settled;
      const due = dateOnly(entry.dueDate);
      const competence = entry.clinicalAppointment
        ? todayYmdSaoPaulo(entry.clinicalAppointment.scheduledAt)
        : entry.type === 'benefit_subscription' && due
          ? due
          : todayYmdSaoPaulo(entry.billingBatch?.billedAt ?? entry.createdAt);
      const paid = entry.paidAt ? todayYmdSaoPaulo(entry.paidAt) : null;
      const billed = toCents(entry.amount);
      const received = toCents(entry.receivedAmount);
      const gap = Math.max(billed - received, 0);
      return {
        id: entry.id,
        category: entry.type,
        competence,
        paid,
        due,
        paymentMethod: entry.paymentMethod,
        gross: toCents(entry.grossAmount),
        deductions: toCents(entry.discountAmount),
        surcharge: toCents(entry.surchargeAmount),
        received,
        balance:
          settled || entry.status === FinancialEntryStatus.paid ? 0 : gap,
        settlementDifference: settled ? gap : 0,
      };
    });
    const expenses = payables.map((payable) => ({
      id: payable.id,
      category: payable.kind,
      competence:
        dateOnly(payable.competenceDate) ?? todayYmdSaoPaulo(payable.createdAt),
      estimatedCompetence: payable.competenceDate === null,
      paid: payable.financialExit
        ? todayYmdSaoPaulo(payable.financialExit.paidAt)
        : null,
      due: dateOnly(payable.dueDate),
      paymentMethod: payable.financialExit?.paymentMethod ?? null,
      amount: toCents(payable.amount),
      disbursed: payable.financialExit
        ? toCents(payable.financialExit.amount)
        : 0,
      balance:
        payable.status === PayableStatus.pending ? toCents(payable.amount) : 0,
    }));

    const inPreviousPeriod = (day: string | null) =>
      day !== null && day >= previousFrom && day <= previousTo;
    return {
      from,
      to,
      today,
      previous: {
        from: previousFrom,
        to: previousTo,
        received: receipts.reduce(
          (sum, item) =>
            sum + (inPreviousPeriod(item.paid) ? item.received : 0),
          0,
        ),
        disbursed: expenses.reduce(
          (sum, item) =>
            sum + (inPreviousPeriod(item.paid) ? item.disbursed : 0),
          0,
        ),
      },
      receipts: receipts.filter(
        (item) =>
          inPeriod(item.competence) || inPeriod(item.paid) || item.balance > 0,
      ),
      expenses: expenses.filter(
        (item) =>
          inPeriod(item.competence) || inPeriod(item.paid) || item.balance > 0,
      ),
    };
  }
}
