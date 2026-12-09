import {
  ClinicalAppointmentStatus,
  InsuranceGuideStatus,
  UserRole,
} from '@prisma/client';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { ClinicalAppointmentsService } from './clinical-appointments.service';

describe('ClinicalAppointmentsService guide finalization', () => {
  const user: JwtPayload = {
    sub: 1,
    usernameLogin: 'fixture',
    role: UserRole.ADMIN,
    patientId: null,
    healthProfessionalId: null,
    jti: 'fixture',
  };
  const input = {
    patientId: 3,
    healthProfessionalId: 5,
    scheduledAt: '2026-12-09T12:00:00Z',
    endsAt: '2026-12-09T12:30:00Z',
    insuranceGuideIds: [7],
  };

  function setup(status: InsuranceGuideStatus, stock = 1) {
    const tx = {
      $queryRaw: jest.fn(),
      $executeRaw: jest.fn().mockResolvedValue(stock),
      insuranceGuide: {
        findFirst: jest
          .fn()
          .mockResolvedValue(status === 'authorized' ? null : { id: 7 }),
      },
      clinicalAppointment: {
        create: jest.fn().mockResolvedValue({ id: 21 }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 21 }),
      },
    };
    const db = {
      patient: { findUnique: jest.fn().mockResolvedValue({ id: 3 }) },
      healthProfessional: {
        findUnique: jest.fn().mockResolvedValue({ id: 5 }),
      },
      insuranceGuide: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 7,
            patientId: 3,
            healthProfessionalId: 5,
            status,
            isBilled: false,
            procedures: [{ procedureId: 11 }],
          },
        ]),
      },
      $transaction: async (fn) => fn(tx),
    };
    const service = new ClinicalAppointmentsService(
      db as never,
      { assertSlotAvailable: jest.fn() } as never,
      {} as never,
    );
    return { service, tx };
  }

  it.each(['pending', 'under_analysis'] as const)(
    '%s guides may be scheduled and cannot consume a session',
    async (status) => {
      const { service, tx } = setup(status);
      await expect(service.create(input, user)).resolves.toEqual({ id: 21 });
      expect(tx.$executeRaw).not.toHaveBeenCalled();
      await expect(
        service.create({ ...input, status: 'finished' }, user),
      ).rejects.toThrow('precisa estar autorizada');
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    },
  );

  it('requires available sessions even when the guide is authorized', async () => {
    const { service } = setup('authorized', 0);
    await expect(
      service.create({ ...input, status: 'finished' }, user),
    ).rejects.toThrow('has no remaining quantity');
  });

  it('consumes the session when finalizing with an authorized guide and balance', async () => {
    const { service, tx } = setup('authorized');
    await expect(
      service.create(
        { ...input, status: ClinicalAppointmentStatus.finished },
        user,
      ),
    ).resolves.toEqual({ id: 21 });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
