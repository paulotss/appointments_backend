import { BadRequestException } from '@nestjs/common';
import { PaymentMethod } from '@prisma/client';
import { patientPaymentFields } from './patient-payment';

describe('patientPaymentFields', () => {
  it('validates the reviewed total and keeps credit installments separate from the charge', () => {
    expect(
      patientPaymentFields(
        {
          paymentMethod: PaymentMethod.credit,
          expectedAmount: 100.21,
          creditInstallmentCount: 3,
        },
        100.21,
      ),
    ).toMatchObject({ paymentMethod: 'credit', creditInstallmentCount: 3 });

    expect(() =>
      patientPaymentFields(
        {
          paymentMethod: PaymentMethod.credit,
          expectedAmount: 100.2,
          creditInstallmentCount: 3,
        },
        100.21,
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      patientPaymentFields(
        {
          paymentMethod: PaymentMethod.pix,
          creditInstallmentCount: 3,
        },
        100.21,
      ),
    ).toThrow(BadRequestException);
  });
});
