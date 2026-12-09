import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  ClinicalAppointmentStatus,
  ClinicalAppointmentType,
  Prisma,
  ServiceTokenScope,
} from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  isServicePrincipal,
  type AuthPrincipal,
} from '../auth/interfaces/jwt-payload.interface';
import { ClinicalAppointmentsService } from '../clinical-appointments/clinical-appointments.service';
import { todayYmdSaoPaulo } from '../common/datetime/sao-paulo-day-bounds';
import { PrismaService } from '../prisma/prisma.service';
import { ScheduleRulesService } from '../schedule-rules/schedule-rules.service';
import {
  AgendaSyncCommitDto,
  AgendaSyncReviewDto,
} from './dto/agenda-sync.dto';

const RESERVING_STATUSES: ClinicalAppointmentStatus[] = [
  'marked',
  'confirmed',
  'waiting',
  'attended',
];

const appointmentSelect = {
  id: true,
  patientId: true,
  healthProfessionalId: true,
  scheduledAt: true,
  endsAt: true,
  status: true,
  type: true,
  saudeVianetAppointmentRef: true,
  procedures: { select: { procedureId: true } },
  insuranceGuides: {
    select: { insuranceGuide: { select: { id: true, healthPlanId: true } } },
  },
} satisfies Prisma.ClinicalAppointmentSelect;

type Appointment = Prisma.ClinicalAppointmentGetPayload<{
  select: typeof appointmentSelect;
}>;
type ReviewDb = Prisma.TransactionClient;

const sortIds = (ids: number[]) => [...ids].sort((a, b) => a - b);

function sameIds(left: number[], right: number[]): boolean {
  if (left.length !== right.length) return false;
  const expected = sortIds(right);
  return sortIds(left).every((id, index) => id === expected[index]);
}

function reviewToken(snapshot: unknown): string {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function normalizedName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toUpperCase();
}

@Injectable()
export class AgendaSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly schedules: ScheduleRulesService,
    private readonly appointments: ClinicalAppointmentsService,
  ) {}

  async status(user: AuthPrincipal) {
    if (!isServicePrincipal(user)) {
      throw new ForbiddenException('A sincronização requer um token de serviço do Higia.');
    }
    const canWrite = user.scopes.includes(ServiceTokenScope.AGENT_DATA_WRITE);
    try {
      await Promise.all([
        this.prisma.patient.findFirst({ select: { saudeVianetPatientRef: true } }),
        this.prisma.clinicalAppointment.findFirst({ select: { saudeVianetAppointmentRef: true } }),
      ]);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2022') {
        return { state: 'migration_pending' as const, canWrite };
      }
      throw error;
    }
    return { state: 'ready' as const, canWrite };
  }

  preview(dto: AgendaSyncReviewDto) {
    return this.review(this.prisma, dto);
  }

  async commit(dto: AgendaSyncCommitDto, user: AuthPrincipal) {
    // The service-token endpoint must never inherit a professional's booking scope.
    if (!isServicePrincipal(user)) {
      throw new ForbiddenException(
        'A confirmação requer um token de serviço do Higia.',
      );
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        const day = todayYmdSaoPaulo(new Date(dto.scheduledAt));
        const professionalDay = [dto.healthProfessionalId, day].join(':');
        // Serialize competing imports for the same patient or professional/day.
        // Acquire each kind of lock consistently to avoid reversing lock order.
        await tx.$queryRaw`
          SELECT 1 FROM pg_advisory_xact_lock(1637384201, hashtext(${dto.patientRef}))
        `;
        await tx.$queryRaw`
          SELECT 1 FROM pg_advisory_xact_lock(1637384202, hashtext(${professionalDay}))
        `;
        if (dto.existingAppointmentId) {
          await tx.$queryRaw`
            SELECT id FROM clinical_appointments WHERE id = ${dto.existingAppointmentId} FOR UPDATE
          `;
        }
        if (dto.insuranceGuideIds?.length) {
          await tx.$queryRaw`
            SELECT id FROM insurance_guides
            WHERE id IN (${Prisma.join(sortIds(dto.insuranceGuideIds))}) ORDER BY id FOR UPDATE
          `;
        }
        const review = await this.review(tx, dto);
        if (review.state === 'already_synced') return review;
        if (
          review.state !== 'ready' ||
          review.reviewToken !== dto.reviewToken
        ) {
          throw new ConflictException({
            message: 'A revisão precisa ser atualizada antes de gravar.',
            review,
          });
        }
        const patientId = review.patient.id;
        const linked = await tx.patient.updateMany({
          where: {
            id: patientId,
            OR: [
              { saudeVianetPatientRef: null },
              { saudeVianetPatientRef: dto.patientRef },
            ],
          },
          data: { saudeVianetPatientRef: dto.patientRef },
        });
        if (linked.count !== 1) {
          throw new ConflictException(
            'O paciente ganhou outro vínculo. Revise o cadastro.',
          );
        }
        if (dto.existingAppointmentId) {
          const result = await tx.clinicalAppointment.updateMany({
            where: {
              id: dto.existingAppointmentId,
              saudeVianetAppointmentRef: null,
            },
            data: { saudeVianetAppointmentRef: dto.sourceRef },
          });
          if (result.count !== 1) {
            throw new ConflictException(
              'O agendamento ganhou outro vínculo. Revise a agenda.',
            );
          }
          return { state: 'linked', appointmentId: dto.existingAppointmentId };
        }
        const appointment = await this.appointments.create(
          {
            patientId,
            healthProfessionalId: dto.healthProfessionalId,
            scheduledAt: dto.scheduledAt,
            endsAt: dto.endsAt,
            insuranceGuideIds: dto.insuranceGuideIds,
            status: ClinicalAppointmentStatus.marked,
          },
          user,
          { tx, sourceRef: dto.sourceRef },
        );
        return { state: 'created', appointmentId: appointment.id };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2002' || error.code === 'P2034')
      ) {
        throw new ConflictException(
          'Houve uma gravação concorrente. Consulte a prévia novamente.',
        );
      }
      throw error;
    }
  }

  private async review(db: ReviewDb, dto: AgendaSyncReviewDto) {
    const start = new Date(dto.scheduledAt);
    const end = new Date(dto.endsAt);
    if (!(start < end))
      throw new BadRequestException('O fim deve ocorrer depois do início.');

    const [imported, linkedPatient, professional, plan, procedures] =
      await Promise.all([
        db.clinicalAppointment.findUnique({
          where: { saudeVianetAppointmentRef: dto.sourceRef },
          select: appointmentSelect,
        }),
        db.patient.findUnique({
          where: { saudeVianetPatientRef: dto.patientRef },
          select: { id: true, name: true, saudeVianetPatientRef: true },
        }),
        db.healthProfessional.findUnique({
          where: { id: dto.healthProfessionalId },
          select: { id: true, name: true, isActive: true },
        }),
        db.healthPlan.findUnique({
          where: { id: dto.healthPlanId },
          select: { id: true, name: true },
        }),
        db.procedure.findMany({
          where: { id: { in: dto.procedureIds } },
          select: { id: true, name: true },
          orderBy: { id: 'asc' },
        }),
      ]);
    if (imported) {
      if (
        linkedPatient &&
        this.matches(imported, dto, linkedPatient.id, start, end)
      ) {
        return { state: 'already_synced' as const, appointmentId: imported.id };
      }
      return {
        state: 'blocked' as const,
        reason: 'imported_appointment_changed',
        appointmentId: imported.id,
        scheduledAt: imported.scheduledAt,
        endsAt: imported.endsAt,
      };
    }
    if (
      !professional?.isActive ||
      !plan ||
      procedures.length !== dto.procedureIds.length
    ) {
      return { state: 'blocked' as const, reason: 'invalid_catalog_selection' };
    }
    if (!dto.patientId && !linkedPatient) {
      const candidates = await db.$queryRaw<
        { id: number; name: string; linked: boolean }[]
      >`
        SELECT id, name, saude_vianet_patient_ref IS NOT NULL AS linked
        FROM patients
        WHERE translate(upper(regexp_replace(btrim(name), '[[:space:]]+', ' ', 'g')),
                        'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ', 'AAAAAEEEEIIIIOOOOOUUUUC')
            = translate(${normalizedName(dto.patientName)},
                        'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ', 'AAAAAEEEEIIIIOOOOOUUUUC')
        ORDER BY id LIMIT 31
      `;
      return {
        state: 'patient_required' as const,
        candidates: candidates.slice(0, 30),
        moreCandidates: candidates.length > 30,
      };
    }
    const selectedPatient = dto.patientId
      ? await db.patient.findUnique({
          where: { id: dto.patientId },
          select: { id: true, name: true, saudeVianetPatientRef: true },
        })
      : linkedPatient;
    if (
      !selectedPatient ||
      (linkedPatient && selectedPatient.id !== linkedPatient.id) ||
      (selectedPatient.saudeVianetPatientRef &&
        selectedPatient.saudeVianetPatientRef !== dto.patientRef)
    ) {
      return { state: 'blocked' as const, reason: 'patient_link_conflict' };
    }

    const patient = {
      id: selectedPatient.id,
      name: selectedPatient.name,
      needsLink: !selectedPatient.saudeVianetPatientRef,
    };
    const criteria = {
      patient,
      professional,
      plan,
      procedures,
      scheduledAt: start.toISOString(),
      endsAt: end.toISOString(),
    };
    const candidates = await db.clinicalAppointment.findMany({
      where: {
        patientId: patient.id,
        scheduledAt: { lt: end },
        endsAt: { gt: start },
      },
      select: appointmentSelect,
      orderBy: { id: 'asc' },
    });
    const existing = candidates.find(
      (appointment) => appointment.id === dto.existingAppointmentId,
    );
    const equivalent = candidates
      .filter(
        (appointment) =>
          this.matches(appointment, dto, patient.id, start, end) &&
          !appointment.saudeVianetAppointmentRef,
      )
      .map((appointment) => ({
        id: appointment.id,
        status: appointment.status,
        guideIds: sortIds(
          appointment.insuranceGuides.map(
            ({ insuranceGuide }) => insuranceGuide.id,
          ),
        ),
      }));
    if (
      dto.existingAppointmentId &&
      (!existing || !equivalent.some(({ id }) => id === existing.id))
    ) {
      return {
        ...criteria,
        state: 'blocked' as const,
        reason: 'existing_appointment_mismatch',
      };
    }
    if (
      (!existing && candidates.length > 0) ||
      (existing && candidates.length > 1)
    ) {
      return {
        ...criteria,
        state: 'existing_appointment_review' as const,
        equivalent,
        overlapping: candidates.map(({ id, status, scheduledAt, endsAt }) => ({
          id,
          status,
          scheduledAt,
          endsAt,
        })),
      };
    }

    const guides = await db.insuranceGuide.findMany({
      where: {
        patientId: patient.id,
        healthProfessionalId: professional.id,
        healthPlanId: plan.id,
      },
      select: {
        id: true,
        guideNumber: true,
        status: true,
        authorizationDate: true,
        expirationDate: true,
        isBilled: true,
        billingBatchGuide: { select: { billingBatchId: true } },
        procedures: {
          select: {
            procedureId: true,
            authorizedQuantity: true,
            usedQuantity: true,
          },
          orderBy: { procedureId: 'asc' },
        },
        _count: {
          select: {
            clinicalAppointmentGuides: {
              where: {
                ...(existing && {
                  clinicalAppointmentId: { not: existing.id },
                }),
                clinicalAppointment: { status: { in: RESERVING_STATUSES } },
              },
            },
          },
        },
      },
      orderBy: { id: 'desc' },
    });
    const day = todayYmdSaoPaulo(start);
    const suggested = guides.map((guide) => {
      const reserved = guide._count.clinicalAppointmentGuides;
      const selectedForExisting = existing?.insuranceGuides.some(
        ({ insuranceGuide }) => insuranceGuide.id === guide.id,
      );
      const available = guide.procedures.length
        ? Math.min(
            ...guide.procedures.map(
              (procedure) =>
                procedure.authorizedQuantity -
                procedure.usedQuantity -
                reserved,
            ),
          )
        : 0;
      const proceduresMatch =
        guide.procedures.length > 0 &&
        guide.procedures.every(({ procedureId }) =>
          dto.procedureIds.includes(procedureId),
        );
      const eligible =
        proceduresMatch &&
        (Boolean(selectedForExisting) ||
          (!guide.isBilled &&
            !guide.billingBatchGuide &&
            guide.authorizationDate.toISOString().slice(0, 10) <= day &&
            guide.expirationDate.toISOString().slice(0, 10) >= day &&
            available > 0));
      const { _count, billingBatchGuide, ...summary } = guide;
      return {
        ...summary,
        billingBatchId: billingBatchGuide?.billingBatchId ?? null,
        reserved,
        available,
        eligible,
      };
    });

    const guideIds = dto.insuranceGuideIds ?? [];
    const selected = sortIds(guideIds).map((id) =>
      suggested.find((guide) => guide.id === id),
    );
    const confirmedGuides = selected.filter((guide) => guide !== undefined);
    const allProcedureIds = confirmedGuides.flatMap((guide) =>
      guide.procedures.map(({ procedureId }) => procedureId),
    );
    const adoptingSelectedGuides =
      !existing ||
      sameIds(
        guideIds,
        existing.insuranceGuides.map(({ insuranceGuide }) => insuranceGuide.id),
      );
    if (
      selected.some((guide) => !guide?.eligible) ||
      !sameIds(allProcedureIds, dto.procedureIds) ||
      !adoptingSelectedGuides
    ) {
      return {
        ...criteria,
        state: 'guide_required' as const,
        reason:
          guideIds.length > 0
            ? 'guide_selection_mismatch'
            : 'guide_selection_required',
        guides: suggested,
        existingAppointmentId: existing?.id,
      };
    }

    if (!existing) {
      const warnings = await this.schedules.evaluate(
        {
          healthProfessionalId: professional.id,
          procedureIds: sortIds(dto.procedureIds),
          scheduledAt: start,
          endsAt: end,
        },
        db,
      );
      if (warnings.length) {
        return {
          ...criteria,
          state: 'blocked' as const,
          reason: 'schedule_rule',
          warnings,
        };
      }
      try {
        await this.appointments.assertSlotAvailable(
          professional.id,
          start,
          end,
          db,
        );
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        return {
          ...criteria,
          state: 'blocked' as const,
          reason: 'schedule_blocked',
        };
      }
    }
    const decision = {
      ...criteria,
      action: existing ? ('link' as const) : ('create' as const),
      guides: confirmedGuides,
      existingAppointmentId: existing?.id,
      existingAppointmentStatus: existing?.status,
    };
    return {
      ...decision,
      state: 'ready' as const,
      reviewToken: reviewToken({
        sourceRef: dto.sourceRef,
        patientRef: dto.patientRef,
        decision,
      }),
    };
  }

  private matches(
    appointment: Appointment,
    dto: AgendaSyncReviewDto,
    patientId: number,
    start: Date,
    end: Date,
  ): boolean {
    return (
      appointment.type === ClinicalAppointmentType.health_plan &&
      appointment.status !== ClinicalAppointmentStatus.absent &&
      appointment.patientId === patientId &&
      appointment.healthProfessionalId === dto.healthProfessionalId &&
      appointment.scheduledAt.getTime() === start.getTime() &&
      appointment.endsAt.getTime() === end.getTime() &&
      sameIds(
        appointment.procedures.map(({ procedureId }) => procedureId),
        dto.procedureIds,
      ) &&
      appointment.insuranceGuides.length > 0 &&
      appointment.insuranceGuides.every(
        ({ insuranceGuide }) =>
          insuranceGuide.healthPlanId === dto.healthPlanId,
      )
    );
  }
}
