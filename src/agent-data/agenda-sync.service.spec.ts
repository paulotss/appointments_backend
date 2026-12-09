import { ConflictException } from '@nestjs/common';
import { AuthPrincipal } from '../auth/interfaces/jwt-payload.interface';
import { AgendaSyncService } from './agenda-sync.service';
import { AgendaSyncReviewDto } from './dto/agenda-sync.dto';

const input: AgendaSyncReviewDto = {
  sourceRef: 'svappt:v1:' + 'a'.repeat(64),
  patientRef: 'svpatient:v1:' + 'b'.repeat(64),
  patientName: 'Pessoa Fictícia',
  scheduledAt: '2026-12-09T09:00:00-03:00',
  endsAt: '2026-12-09T09:30:00-03:00',
  patientId: 1,
  healthProfessionalId: 2,
  healthPlanId: 3,
  procedureIds: [4, 5],
  insuranceGuideIds: [6, 7],
};
const caller: AuthPrincipal = {
  typ: 'service',
  sub: 1,
  jti: 'fixture',
  scopes: ['AGENT_DATA_READ', 'AGENT_DATA_WRITE'],
};

function guide(id: number, procedureId: number, reserved = 0) {
  return {
    id,
    guideNumber: null,
    status: 'pending',
    authorizationDate: new Date('2026-12-01'),
    expirationDate: new Date('2027-01-01'),
    isBilled: false,
    billingBatchGuide: null,
    procedures: [{ procedureId, authorizedQuantity: 1, usedQuantity: 0 }],
    _count: { clinicalAppointmentGuides: reserved },
  };
}

function setup() {
  const patient = {
    id: 1,
    name: 'Pessoa Fictícia',
    saudeVianetPatientRef: null,
  };
  const db = {
    patient: {
      findUnique: jest.fn().mockResolvedValue(patient),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    healthProfessional: {
      findUnique: jest
        .fn()
        .mockResolvedValue({
          id: 2,
          name: 'Profissional fictício',
          isActive: true,
        }),
    },
    healthPlan: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 3, name: 'Plano fictício' }),
    },
    procedure: {
      findMany: jest.fn().mockResolvedValue([
        { id: 4, name: 'P1' },
        { id: 5, name: 'P2' },
      ]),
    },
    clinicalAppointment: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    insuranceGuide: {
      findMany: jest.fn().mockResolvedValue([guide(6, 4), guide(7, 5)]),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn().mockImplementation(async (fn) => fn(db)),
  };
  const rules = { evaluate: jest.fn().mockResolvedValue([]) };
  const appointments = {
    assertSlotAvailable: jest.fn(),
    create: jest.fn().mockResolvedValue({ id: 8 }),
  };
  return {
    db,
    rules,
    appointments,
    service: new AgendaSyncService(
      db as never,
      rules as never,
      appointments as never,
    ),
  };
}

function existingAppointment(originRef: string | null) {
  return {
    id: 8,
    type: 'health_plan',
    status: 'marked',
    saudeVianetAppointmentRef: originRef,
    patientId: 1,
    healthProfessionalId: 2,
    scheduledAt: new Date(input.scheduledAt),
    endsAt: new Date(input.endsAt),
    procedures: [{ procedureId: 4 }, { procedureId: 5 }],
    insuranceGuides: [6, 7].map((id) => ({
      insuranceGuide: { id, healthPlanId: 3 },
    })),
  };
}

describe('AgendaSyncService', () => {
  it('offers namesake candidates without binding by name', async () => {
    const { db, service } = setup();
    db.patient.findUnique.mockResolvedValue(null);
    db.$queryRaw.mockResolvedValue([
      { id: 1, name: input.patientName, linked: false },
      { id: 9, name: input.patientName, linked: false },
    ]);
    const review = await service.preview({
      ...input,
      patientId: undefined,
      insuranceGuideIds: undefined,
    });
    expect(review).toMatchObject({
      state: 'patient_required',
      candidates: [{ id: 1 }, { id: 9 }],
    });
    expect(db.patient.updateMany).not.toHaveBeenCalled();
  });

  it('allows combining provisional guides only with available balance and exact procedures', async () => {
    const { db, service } = setup();
    expect(await service.preview(input)).toMatchObject({
      state: 'ready',
      guides: [{ status: 'pending' }, { status: 'pending' }],
    });
    db.insuranceGuide.findMany.mockResolvedValueOnce([
      guide(6, 4, 1),
      guide(7, 5),
    ]);
    expect(await service.preview(input)).toMatchObject({
      state: 'guide_required',
      guides: [{ eligible: false, reserved: 1 }, { eligible: true }],
    });
    db.insuranceGuide.findMany.mockResolvedValueOnce([
      guide(6, 4),
      guide(7, 4),
    ]);
    expect(await service.preview(input)).toMatchObject({
      state: 'guide_required',
    });
  });

  it('links a reviewed matching appointment and recognizes the subsequent replay', async () => {
    const { db, service, appointments } = setup();
    db.clinicalAppointment.findMany.mockResolvedValue([
      existingAppointment(null),
    ]);
    expect(await service.preview(input)).toMatchObject({
      state: 'existing_appointment_review',
      equivalent: [{ id: 8, guideIds: [6, 7] }],
    });
    const dto = { ...input, existingAppointmentId: 8 };
    const review = await service.preview(dto);
    if (review.state !== 'ready')
      throw Error('A ready linking review was expected');
    const commit = { ...dto, reviewToken: review.reviewToken };
    expect(await service.commit(commit, caller)).toEqual({
      state: 'linked',
      appointmentId: 8,
    });
    expect(appointments.create).not.toHaveBeenCalled();
    db.clinicalAppointment.findUnique.mockResolvedValue(
      existingAppointment(input.sourceRef),
    );
    expect(await service.commit(commit, caller)).toEqual({
      state: 'already_synced',
      appointmentId: 8,
    });
    expect(db.clinicalAppointment.updateMany).toHaveBeenCalledTimes(1);
  });

  it('rejects confirmation when a verified guide changes after preview', async () => {
    const { db, service, appointments } = setup();
    const preview = await service.preview(input);
    if (preview.state !== 'ready')
      throw Error('A ready creation review was expected');
    db.insuranceGuide.findMany.mockResolvedValue([
      { ...guide(6, 4), status: 'authorized' },
      guide(7, 5),
    ]);
    await expect(
      service.commit({ ...input, reviewToken: preview.reviewToken }, caller),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(db.patient.updateMany).not.toHaveBeenCalled();
    expect(appointments.create).not.toHaveBeenCalled();
  });

  it('reports schedule rule conflicts with the original start and end', async () => {
    const { rules, service } = setup();
    rules.evaluate.mockResolvedValue([{ code: 'duration_mismatch' }]);
    expect(await service.preview(input)).toMatchObject({
      state: 'blocked',
      reason: 'schedule_rule',
      scheduledAt: new Date(input.scheduledAt).toISOString(),
      endsAt: new Date(input.endsAt).toISOString(),
    });
  });
});
