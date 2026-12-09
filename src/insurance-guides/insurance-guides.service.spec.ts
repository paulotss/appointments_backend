/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { InsuranceGuidesService } from './insurance-guides.service';

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '7.5.0',
    meta: { target: ['guide_number'] },
  });
}

describe('InsuranceGuidesService guide numbers', () => {
  const prisma = {
    healthPlan: { findUnique: jest.fn() },
    patient: { findUnique: jest.fn() },
    healthProfessional: { findUnique: jest.fn() },
    procedure: { findMany: jest.fn() },
    healthProfessionalSpecialty: { findMany: jest.fn() },
    healthPlanProcedure: { findMany: jest.fn() },
    insuranceGuide: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  const fileStorage = { remove: jest.fn(), saveGuideFile: jest.fn(), getStream: jest.fn() };
  const service = new InsuranceGuidesService(
    prisma as never,
    fileStorage as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.healthPlan.findUnique.mockResolvedValue({
      id: 1,
      submissionDeadlineDays: 10,
    });
    prisma.patient.findUnique.mockResolvedValue({ id: 2 });
    prisma.healthProfessional.findUnique.mockResolvedValue({ id: 3 });
    prisma.procedure.findMany.mockResolvedValue([
      { id: 9, specialtyId: 4, tissGuideType: 'consulta' },
    ]);
    prisma.healthProfessionalSpecialty.findMany.mockResolvedValue([
      { specialtyId: 4, specialty: { cbosCode: '225125' } },
    ]);
    prisma.healthPlanProcedure.findMany.mockResolvedValue([
      { procedureId: 9, value: 80 },
    ]);
  });

  it('stores the operator number separately when creating a guide', async () => {
    prisma.insuranceGuide.create.mockResolvedValue({ id: 10 });

    await service.create({
      healthPlanId: 1,
      patientId: 2,
      healthProfessionalId: 3,
      executorCbosCode: '225125',
      guideNumber: '000123',
      operatorGuideNumber: ' 000789 ',
      procedures: [{ procedureId: 9, authorizedQuantity: 1 }],
    });

    expect(prisma.insuranceGuide.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          guideNumber: '000123',
          operatorGuideNumber: '000789',
        }),
      }),
    );
  });

  it.each([undefined, 'pending', 'under_analysis'] as const)(
    'rejects creating finished sessions when the guide status is %s',
    async (status) => {
      prisma.$transaction.mockImplementation(async (callback) => callback(prisma));
      await expect(service.create({
        healthPlanId: 1,
        patientId: 2,
        healthProfessionalId: 3,
        executorCbosCode: '225125',
        authorizationDate: '2024-01-01',
        status,
        procedures: [{ procedureId: 9, authorizedQuantity: 1, sessionDates: ['2024-01-01'] }],
      }, undefined, { role: UserRole.ADMIN })).rejects.toThrow('precisa estar autorizada');
      expect(prisma.insuranceGuide.create).not.toHaveBeenCalled();
    },
  );

  it('updates, clears and preserves the operator number independently of the provider number', async () => {
    const existing = {
      id: 10,
      guideNumber: '000123',
      operatorGuideNumber: '000456',
      healthPlanId: 1,
      healthProfessionalId: 3,
      tissGuideType: 'consulta',
      procedures: [],
      documents: [],
    };
    prisma.insuranceGuide.findUnique.mockResolvedValue(existing);
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.insuranceGuide.update.mockImplementation(
      async ({ data }) => ({ ...existing, ...data }),
    );

    for (const [dto, expectedNumber] of [
      [{ operatorGuideNumber: ' 000789 ' }, '000789'],
      [{ operatorGuideNumber: '   ' }, null],
      [{ operatorGuideNumber: null }, null],
      [{}, '000456'],
    ] as const) {
      const updated = await service.update(10, dto);
      expect(updated.guideNumber).toBe('000123');
      expect(updated.operatorGuideNumber).toBe(expectedNumber);
    }
  });

  it('rejects create when guideNumber already exists', async () => {
    prisma.insuranceGuide.create.mockRejectedValue(uniqueConstraintError());

    await expect(
      service.create({
        healthPlanId: 1,
        patientId: 2,
        healthProfessionalId: 3,
        executorCbosCode: '225125',
        guideNumber: 'ABC-1',
        procedures: [{ procedureId: 9, authorizedQuantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects update when guideNumber already exists', async () => {
    prisma.insuranceGuide.findUnique.mockResolvedValue({
      id: 10,
      healthPlanId: 1,
      patientId: 2,
      healthProfessionalId: 3,
      procedures: [
        { procedureId: 9, authorizedQuantity: 1, usedQuantity: 0 },
      ],
      documents: [],
    });
    prisma.$transaction.mockImplementation(
      async (callback: (client: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.insuranceGuide.update.mockRejectedValue(uniqueConstraintError());

    await expect(
      service.update(10, { guideNumber: 'ABC-1' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('InsuranceGuidesService tissGuideType homogeneity', () => {
  const prisma = {
    healthPlan: { findUnique: jest.fn() },
    patient: { findUnique: jest.fn() },
    healthProfessional: { findUnique: jest.fn() },
    procedure: { findMany: jest.fn() },
    healthProfessionalSpecialty: { findMany: jest.fn() },
    healthPlanProcedure: { findMany: jest.fn() },
    insuranceGuide: {
      create: jest.fn(),
    },
  };
  const fileStorage = { remove: jest.fn(), saveGuideFile: jest.fn(), getStream: jest.fn() };
  const service = new InsuranceGuidesService(
    prisma as never,
    fileStorage as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.healthPlan.findUnique.mockResolvedValue({
      id: 1,
      submissionDeadlineDays: 10,
    });
    prisma.patient.findUnique.mockResolvedValue({ id: 2 });
    prisma.healthProfessional.findUnique.mockResolvedValue({ id: 3 });
    prisma.healthProfessionalSpecialty.findMany.mockResolvedValue([
      { specialtyId: 4, specialty: { cbosCode: '225125' } },
    ]);
  });

  it('rejects mixing consulta and sp_sadt procedures', async () => {
    prisma.procedure.findMany.mockResolvedValue([
      { id: 9, specialtyId: 4, tissGuideType: 'consulta' },
      { id: 10, specialtyId: 4, tissGuideType: 'sp_sadt' },
    ]);

    await expect(
      service.create({
        healthPlanId: 1,
        patientId: 2,
        healthProfessionalId: 3,
        executorCbosCode: '225125',
        procedures: [
          { procedureId: 9, authorizedQuantity: 1 },
          { procedureId: 10, authorizedQuantity: 1 },
        ],
      }),
    ).rejects.toMatchObject({
      message: 'procedures cannot mix consulta and sp_sadt tissGuideType',
    });
  });

  it('rejects procedures from different specialties', async () => {
    prisma.procedure.findMany.mockResolvedValue([
      { id: 9, specialtyId: 4, tissGuideType: 'sp_sadt' },
      { id: 10, specialtyId: 5, tissGuideType: 'sp_sadt' },
    ]);
    prisma.healthProfessionalSpecialty.findMany.mockResolvedValue([
      { specialtyId: 4 },
      { specialtyId: 5 },
    ]);

    await expect(
      service.create({
        healthPlanId: 1,
        patientId: 2,
        healthProfessionalId: 3,
        executorCbosCode: '225125',
        procedures: [
          { procedureId: 9, authorizedQuantity: 1 },
          { procedureId: 10, authorizedQuantity: 1 },
        ],
      }),
    ).rejects.toMatchObject({
      message: 'procedures must belong to the same specialty',
    });
  });

  it('rejects consulta guides with more than one procedure', async () => {
    prisma.procedure.findMany.mockResolvedValue([
      { id: 9, specialtyId: 4, tissGuideType: 'consulta' },
      { id: 11, specialtyId: 4, tissGuideType: 'consulta' },
    ]);

    await expect(
      service.create({
        healthPlanId: 1,
        patientId: 2,
        healthProfessionalId: 3,
        executorCbosCode: '225125',
        procedures: [
          { procedureId: 9, authorizedQuantity: 1 },
          { procedureId: 11, authorizedQuantity: 1 },
        ],
      }),
    ).rejects.toMatchObject({
      message: 'consulta guides must contain exactly one procedure',
    });
  });
});

describe('InsuranceGuidesService manual used quantity', () => {
  const prisma = {
    healthPlan: { findUnique: jest.fn() },
    patient: { findUnique: jest.fn() },
    healthProfessional: { findUnique: jest.fn() },
    procedure: { findMany: jest.fn() },
    healthProfessionalSpecialty: { findMany: jest.fn() },
    healthPlanProcedure: { findMany: jest.fn() },
    insuranceGuide: {
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    requestingProfessional: { upsert: jest.fn() },
  };
  const fileStorage = { remove: jest.fn(), saveGuideFile: jest.fn(), getStream: jest.fn() };
  const service = new InsuranceGuidesService(
    prisma as never,
    fileStorage as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.healthPlan.findUnique.mockResolvedValue({
      id: 1,
      submissionDeadlineDays: 10,
    });
    prisma.patient.findUnique.mockResolvedValue({ id: 2 });
    prisma.healthProfessional.findUnique.mockResolvedValue({ id: 3 });
    prisma.procedure.findMany.mockResolvedValue([
      { id: 9, specialtyId: 4, tissGuideType: 'consulta' },
    ]);
    prisma.healthProfessionalSpecialty.findMany.mockResolvedValue([
      { specialtyId: 4, specialty: { cbosCode: '225125' } },
    ]);
    prisma.healthPlanProcedure.findMany.mockResolvedValue([
      { procedureId: 9, value: 80 },
    ]);
    prisma.insuranceGuide.create.mockResolvedValue({ id: 1 });
    prisma.insuranceGuide.findMany.mockResolvedValue([]);
    prisma.insuranceGuide.count.mockResolvedValue(0);
  });

  it('stores usedQuantity when an admin creates the guide', async () => {
    await service.create(
      {
        healthPlanId: 1,
        patientId: 2,
        healthProfessionalId: 3,
        executorCbosCode: '225125',
        procedures: [{ procedureId: 9, authorizedQuantity: 10, usedQuantity: 4 }],
      },
      undefined,
      { role: UserRole.ADMIN },
    );

    expect(prisma.insuranceGuide.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          participationDegree: '12',
          procedures: {
            create: [
              expect.objectContaining({
                procedureId: 9,
                authorizedQuantity: 10,
                usedQuantity: 4,
              }),
            ],
          },
        }),
      }),
    );
  });

  it('rejects usedQuantity from a non-admin', async () => {
    await expect(
      service.create({
        healthPlanId: 1,
        patientId: 2,
        healthProfessionalId: 3,
        executorCbosCode: '225125',
        procedures: [{ procedureId: 9, authorizedQuantity: 10, usedQuantity: 4 }],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.insuranceGuide.create).not.toHaveBeenCalled();
  });

  it('rejects usedQuantity above the authorized quantity', async () => {
    await expect(
      service.create(
        {
          healthPlanId: 1,
          patientId: 2,
          healthProfessionalId: 3,
          executorCbosCode: '225125',
          procedures: [{ procedureId: 9, authorizedQuantity: 2, usedQuantity: 5 }],
        },
        undefined,
        { role: UserRole.ADMIN },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.insuranceGuide.create).not.toHaveBeenCalled();
  });

  it('keeps usedQuantity at 0 when it is omitted', async () => {
    await service.create({
      healthPlanId: 1,
      patientId: 2,
      healthProfessionalId: 3,
      executorCbosCode: '225125',
      procedures: [{ procedureId: 9, authorizedQuantity: 1 }],
    });

    expect(prisma.insuranceGuide.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          procedures: {
            create: [expect.objectContaining({ usedQuantity: 0 })],
          },
        }),
      }),
    );
  });

  it('saves the same requesting professional twice when the CBOS differs', async () => {
    prisma.procedure.findMany.mockResolvedValue([
      { id: 9, specialtyId: 4, tissGuideType: 'sp_sadt' },
    ]);
    const requester = {
      name: 'Ana Paula Lara Barcelos',
      councilType: 'CRM' as const,
      councilNumber: '16906',
      councilUf: 'DF',
      cbosCode: '225125',
    };
    await service.create({
      healthPlanId: 1,
      patientId: 2,
      healthProfessionalId: 3,
      executorCbosCode: '225125',
      requester,
      saveRequesterForNextAuthorizations: true,
      procedures: [{ procedureId: 9, authorizedQuantity: 1 }],
    });
    await service.create({
      healthPlanId: 1,
      patientId: 2,
      healthProfessionalId: 3,
      executorCbosCode: '225125',
      requester: { ...requester, cbosCode: '225120' },
      saveRequesterForNextAuthorizations: true,
      procedures: [{ procedureId: 9, authorizedQuantity: 1 }],
    });

    expect(prisma.requestingProfessional.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          councilType_councilNumber_councilUf_cbosCode: expect.objectContaining({
            cbosCode: '225125',
          }),
        },
      }),
    );
    expect(prisma.requestingProfessional.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          councilType_councilNumber_councilUf_cbosCode: expect.objectContaining({
            cbosCode: '225120',
          }),
        },
      }),
    );
  });

  it('lists only guides without an appointment when requested', async () => {
    await service.findAll({ withoutAppointment: true, page: 1, limit: 50 });

    expect(prisma.insuranceGuide.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clinicalAppointmentGuides: { none: {} },
        }),
      }),
    );
  });

  it('filters non-billed guides on the server when isBilled is false', async () => {
    await service.findAll({ isBilled: false, page: 1, limit: 50 });

    expect(prisma.insuranceGuide.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ isBilled: false }),
      }),
    );
    expect(prisma.insuranceGuide.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ isBilled: false }),
    });
  });
});
