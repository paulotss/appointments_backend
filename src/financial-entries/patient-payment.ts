import { BadRequestException } from '@nestjs/common';
import { PaymentMethod } from '@prisma/client';
import { moneyToCents } from '../finance/money';
import { PatientPaymentDto } from './dto/financial-entry.dto';

export function patientPaymentFields(dto: PatientPaymentDto, amount: number) {
  const cents = moneyToCents(amount);
  if (
    dto.expectedAmount != null &&
    moneyToCents(dto.expectedAmount) !== cents
  ) {
    throw new BadRequestException(
      'O total da cobrança mudou. Reabra o recebimento e confira o valor.',
    );
  }
  if (
    dto.creditInstallmentCount &&
    dto.creditInstallmentCount > Math.max(cents, 1)
  ) {
    throw new BadRequestException(
      'O valor não permite essa quantidade de parcelas.',
    );
  }
  if (
    dto.paymentMethod !== PaymentMethod.credit &&
    dto.creditInstallmentCount != null
  ) {
    throw new BadRequestException(
      'Parcelamento disponível somente no crédito.',
    );
  }

  return {
    paymentMethod: dto.paymentMethod,
    paidAt: dto.paidAt ? new Date(dto.paidAt) : new Date(),
    creditInstallmentCount:
      dto.paymentMethod === PaymentMethod.credit
        ? (dto.creditInstallmentCount ?? 1)
        : undefined,
    receiptRequestId: dto.receiptRequestId,
    notes: dto.notes,
    paymentReference: dto.paymentReference?.trim() || undefined,
    receivingAccount: dto.receivingAccount?.trim() || undefined,
  };
}
