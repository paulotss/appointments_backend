import { ConflictException } from '@nestjs/common';
import { PaymentMethod } from '@prisma/client';
import { FinancialEntriesController } from './financial-entries.controller';

describe('Patient payment confirmation', () => {
  const financialEntries = { findReceipt: jest.fn() };
  const packages = { create: jest.fn() };
  const controller = new FinancialEntriesController(
    financialEntries as never,
    {} as never,
    packages as never,
    {} as never,
  );
  const request = {
    patientId: 1,
    packageId: 2,
    paymentMethod: PaymentMethod.pix,
    receiptRequestId: 'c2af6602-bb35-4c0a-82a0-cf748a6dfc83',
  };
  const receipt = { id: 3, patientPackage: { patientId: 1, packageId: 2 } };

  beforeEach(() => jest.resetAllMocks());

  it('returns the committed receipt on retry without creating a second package', async () => {
    financialEntries.findReceipt
      .mockResolvedValueOnce(null)
      .mockResolvedValue(receipt);
    packages.create.mockResolvedValue({ id: 4 });

    await expect(controller.receivePackage(request)).resolves.toEqual(receipt);
    await expect(controller.receivePackage(request)).resolves.toEqual(receipt);

    expect(packages.create).toHaveBeenCalledTimes(1);
  });

  it('rejects reuse of a request identifier for a different charge', async () => {
    financialEntries.findReceipt.mockResolvedValue(receipt);

    await expect(
      controller.receivePackage({ ...request, packageId: 5 }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(packages.create).not.toHaveBeenCalled();
  });
});
