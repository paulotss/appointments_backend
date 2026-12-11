import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { AuthPrincipal } from '../auth/interfaces/jwt-payload.interface';
import { AgendaStatusSyncService } from './agenda-status-sync.service';
import { AgendaStatusReviewDto } from './dto/agenda-status-sync.dto';

const user: AuthPrincipal = {
  typ: 'service',
  sub: 1,
  jti: 'fixture',
  scopes: ['AGENT_DATA_READ', 'AGENT_DATA_WRITE'],
};
const input: AgendaStatusReviewDto = {
  sourceRef: 'svappt:v1:' + 'a'.repeat(64),
  patientRef: 'svpatient:v1:' + 'b'.repeat(64),
  sourceRevision: 'c'.repeat(64),
  scheduledAt: '2026-12-11T11:00:00-03:00',
  endsAt: '2026-12-11T11:30:00-03:00',
  targetStatus: 'attended',
};

function setup() {
  const guide = {
    id: 7,
    status: 'authorized',
    patientId: 3,
    healthProfessionalId: 4,
    guideNumber: 'fixture',
    isBilled: false,
    billingBatchGuide: null,
    healthPlan: { id: 2, name: 'Plano fictício' },
    procedures: [{ procedureId: 6, authorizedQuantity: 1, usedQuantity: 0 }],
  };
  const appointment = {
    id: 5,
    type: 'health_plan',
    status: 'marked',
    scheduledAt: new Date(input.scheduledAt),
    endsAt: new Date(input.endsAt),
    patient: {
      id: 3,
      name: 'Paciente fictício',
      saudeVianetPatientRef: input.patientRef,
    },
    healthProfessional: { id: 4, name: 'Profissional fictício' },
    insuranceGuides: [{ insuranceGuide: guide }],
    procedures: [
      {
        insuranceGuideId: 7,
        origin: 'health_plan',
        procedure: { id: 6, name: 'Procedimento fictício' },
      },
    ],
  };
  const db = {
    clinicalAppointment: {
      findUnique: jest.fn().mockResolvedValue(appointment),
      findMany: jest
        .fn()
        .mockResolvedValue([
          {
            id: 5,
            saudeVianetAppointmentRef: input.sourceRef,
            status: 'marked',
            scheduledAt: appointment.scheduledAt,
          },
        ]),
      update: jest.fn().mockImplementation(async ({ data }) => {
        appointment.status = data.status;
        return { id: appointment.id, status: appointment.status };
      }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn().mockImplementation(async (fn) => fn(db)),
  };
  const appointments = { consumeGuideSessions: jest.fn() };
  return {
    appointment,
    appointments,
    guide,
    db,
    service: new AgendaStatusSyncService(db as never, appointments as never),
  };
}

describe('AgendaStatusSyncService', () => {
  it('lists only linkage metadata for the clinical day', async () => {
    const { db, service } = setup();
    const list = await service.list('2026-12-11', user);
    expect(list.appointments).toEqual([
      {
        appointmentId: 5,
        sourceRef: input.sourceRef,
        status: 'marked',
        scheduledAt: new Date(input.scheduledAt),
      },
    ]);
    expect(
      db.clinicalAppointment.findMany.mock.calls[0][0].where.scheduledAt,
    ).toEqual({
      gte: new Date('2026-12-11T03:00:00Z'),
      lt: new Date('2026-12-12T03:00:00Z'),
    });
  });

  it('only updates status, and repeating the action returns the current value', async () => {
    const { service, db, appointments } = setup();
    const review = await service.preview(input, user);
    if (review.state !== 'ready') throw Error('expected a review');
    const request = { ...input, reviewToken: review.reviewToken };
    expect(await service.commit(request, user)).toMatchObject({
      state: 'updated',
      appointmentId: 5,
      status: 'attended',
    });
    expect(await service.commit(request, user)).toMatchObject({
      state: 'unchanged',
      appointmentId: 5,
    });
    expect(db.clinicalAppointment.update).toHaveBeenCalledTimes(1);
    expect(db.clinicalAppointment.update.mock.calls[0][0].data).toEqual({
      status: 'attended',
    });
    expect(appointments.consumeGuideSessions).not.toHaveBeenCalled();
  });

  it('requires a matched appointment and leaves regressions for manual review', async () => {
    const { appointment, service } = setup();
    expect(
      await service.preview(
        { ...input, scheduledAt: '2026-12-11T13:00:00-03:00' },
        user,
      ),
    ).toMatchObject({
      state: 'blocked',
      reason: 'identity_or_schedule_changed',
    });
    appointment.status = 'finished';
    expect(await service.preview(input, user)).toMatchObject({
      state: 'blocked',
      reason: 'manual_status_review',
    });
    await expect(
      service.list('2026-12-11', {
        typ: 'user', sub: 1, jti: 'fixture', usernameLogin: 'fixture',
        role: 'ADMIN', patientId: null, healthProfessionalId: null,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('uses existing guide consumption only when finalizing a valid and unchanged review', async () => {
    const { guide, service, db, appointments } = setup();
    const target = { ...input, targetStatus: 'finished' as const };
    guide.status = 'pending';
    expect(await service.preview(target, user)).toMatchObject({
      state: 'blocked',
      problems: [{ reason: 'guide_not_authorized', guideId: 7 }],
    });
    guide.status = 'authorized';
    const ready = await service.preview(target, user);
    if (ready.state !== 'ready') throw Error('expected a review');
    const request = { ...target, reviewToken: ready.reviewToken };
    guide.procedures[0].usedQuantity = 1;
    expect(await service.preview(target, user)).toMatchObject({
      state: 'blocked',
      problems: [{ reason: 'guide_without_balance', guideId: 7 }],
    });
    await expect(service.commit(request, user)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(db.clinicalAppointment.update).not.toHaveBeenCalled();
    guide.procedures[0].usedQuantity = 0;
    expect(await service.commit(request, user)).toMatchObject({
      state: 'updated',
      status: 'finished',
    });
    await service.commit(request, user);
    expect(appointments.consumeGuideSessions).toHaveBeenCalledTimes(1);
  });
});
