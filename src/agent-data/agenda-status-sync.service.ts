import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  ClinicalAppointmentProcedureOrigin,
  ClinicalAppointmentStatus,
  ClinicalAppointmentType,
  InsuranceGuideStatus,
  Prisma,
} from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  isServicePrincipal,
  type AuthPrincipal,
} from '../auth/interfaces/jwt-payload.interface';
import { ClinicalAppointmentsService } from '../clinical-appointments/clinical-appointments.service';
import {
  addCalendarDaysYmd,
  startOfDaySaoPaulo,
} from '../common/datetime/sao-paulo-day-bounds';
import { PrismaService } from '../prisma/prisma.service';
import {
  AgendaStatusCommitDto,
  AgendaStatusReviewDto,
} from './dto/agenda-status-sync.dto';

const transitions: Record<
  ClinicalAppointmentStatus,
  readonly ClinicalAppointmentStatus[]
> = {
  marked: ['confirmed', 'waiting', 'attended', 'finished', 'absent'],
  confirmed: ['waiting', 'attended', 'finished', 'absent'],
  waiting: ['attended', 'finished', 'absent'],
  attended: ['finished'],
  finished: [],
  absent: [],
};

const selectAppointment = {
  id: true,
  type: true,
  status: true,
  scheduledAt: true,
  endsAt: true,
  patient: { select: { id: true, name: true, saudeVianetPatientRef: true } },
  healthProfessional: { select: { id: true, name: true } },
  procedures: {
    orderBy: { procedureId: 'asc' },
    select: {
      origin: true,
      insuranceGuideId: true,
      procedure: { select: { id: true, name: true } },
    },
  },
  insuranceGuides: {
    orderBy: { insuranceGuideId: 'asc' },
    select: {
      insuranceGuide: {
        select: {
          id: true,
          guideNumber: true,
          status: true,
          isBilled: true,
          patientId: true,
          healthProfessionalId: true,
          billingBatchGuide: { select: { billingBatchId: true } },
          healthPlan: { select: { id: true, name: true } },
          procedures: {
            orderBy: { procedureId: 'asc' },
            select: {
              procedureId: true,
              authorizedQuantity: true,
              usedQuantity: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.ClinicalAppointmentSelect;

type Appointment = Prisma.ClinicalAppointmentGetPayload<{
  select: typeof selectAppointment;
}>;

function guideProblems(appointment: Appointment) {
  const guides = appointment.insuranceGuides.map(
    ({ insuranceGuide }) => insuranceGuide,
  );
  const procedureLinks = appointment.procedures
    .map(
      ({ insuranceGuideId, procedure }) =>
        `${insuranceGuideId}:${procedure.id}`,
    )
    .sort();
  const guideLinks = guides
    .flatMap((guide) =>
      guide.procedures.map(({ procedureId }) => `${guide.id}:${procedureId}`),
    )
    .sort();
  if (
    procedureLinks.length !== guideLinks.length ||
    procedureLinks.some((link, index) => link !== guideLinks[index])
  ) {
    return [{ reason: 'guide_procedures_changed' as const }];
  }
  return guides.flatMap((guide) => {
    if (
      guide.patientId !== appointment.patient.id ||
      guide.healthProfessionalId !== appointment.healthProfessional.id ||
      guide.isBilled ||
      guide.billingBatchGuide ||
      guide.procedures.length === 0
    ) {
      return [{ reason: 'guide_incompatible', guideId: guide.id }];
    }
    if (guide.status !== InsuranceGuideStatus.authorized) {
      return [{ reason: 'guide_not_authorized', guideId: guide.id }];
    }
    if (
      guide.procedures.some(
        (item) => item.usedQuantity >= item.authorizedQuantity,
      )
    ) {
      return [{ reason: 'guide_without_balance', guideId: guide.id }];
    }
    return [];
  });
}

@Injectable()
export class AgendaStatusSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appointments: ClinicalAppointmentsService,
  ) {}

  async list(date: string, user: AuthPrincipal) {
    this.requireServiceUser(user);
    const appointments = await this.prisma.clinicalAppointment.findMany({
      where: {
        saudeVianetAppointmentRef: { not: null },
        scheduledAt: {
          gte: startOfDaySaoPaulo(date),
          lt: startOfDaySaoPaulo(addCalendarDaysYmd(date, 1)),
        },
      },
      orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        saudeVianetAppointmentRef: true,
        status: true,
        scheduledAt: true,
      },
    });
    return {
      state: 'ok',
      date,
      appointments: appointments.map(
        ({ id, saudeVianetAppointmentRef, ...row }) => ({
          appointmentId: id,
          sourceRef: saudeVianetAppointmentRef,
          ...row,
        }),
      ),
    };
  }

  preview(dto: AgendaStatusReviewDto, user: AuthPrincipal) {
    this.requireServiceUser(user);
    return this.review(this.prisma, dto);
  }

  async commit(dto: AgendaStatusCommitDto, user: AuthPrincipal) {
    this.requireServiceUser(user);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id FROM "clinical_appointments"
        WHERE "saude_vianet_appointment_ref" = ${dto.sourceRef} FOR UPDATE
      `;
      if (dto.targetStatus === ClinicalAppointmentStatus.finished) {
        await tx.$queryRaw`
          SELECT guide.id FROM "insurance_guides" AS guide
          JOIN "clinical_appointment_guides" AS link ON link."insurance_guide_id" = guide.id
          JOIN "clinical_appointments" AS appointment ON appointment.id = link."clinical_appointment_id"
          WHERE appointment."saude_vianet_appointment_ref" = ${dto.sourceRef}
          ORDER BY guide.id FOR UPDATE OF guide
        `;
      }
      const review = await this.review(tx, dto);
      if (review.state === 'unchanged') return review;
      if (review.state !== 'ready' || review.reviewToken !== dto.reviewToken) {
        throw new ConflictException(
          'A revisão do status mudou. Consulte a prévia novamente.',
        );
      }
      if (dto.targetStatus === ClinicalAppointmentStatus.finished) {
        await this.appointments.consumeGuideSessions(tx, review.guides);
      }
      const { id, status } = await tx.clinicalAppointment.update({
        where: { id: review.appointmentId },
        data: { status: dto.targetStatus },
        select: { id: true, status: true },
      });
      return {
        state: 'updated',
        appointmentId: id,
        previousStatus: review.currentStatus,
        status,
      };
    });
  }

  private requireServiceUser(user: AuthPrincipal) {
    if (!isServicePrincipal(user)) {
      throw new ForbiddenException(
        'A conferência requer um token de serviço do Higia.',
      );
    }
  }

  private async review(
    db: Prisma.TransactionClient,
    dto: AgendaStatusReviewDto,
  ) {
    const appointment = await db.clinicalAppointment.findUnique({
      where: { saudeVianetAppointmentRef: dto.sourceRef },
      select: selectAppointment,
    });
    if (!appointment) return { state: 'unlinked' as const };
    const { id, status, patient, healthProfessional, scheduledAt, endsAt } =
      appointment;
    const context = {
      appointmentId: id,
      currentStatus: status,
      targetStatus: dto.targetStatus,
    };
    if (
      patient.saudeVianetPatientRef !== dto.patientRef ||
      scheduledAt.getTime() !== new Date(dto.scheduledAt).getTime() ||
      endsAt.getTime() !== new Date(dto.endsAt).getTime()
    ) {
      return {
        ...context,
        state: 'blocked' as const,
        reason: 'identity_or_schedule_changed',
      };
    }
    if (
      appointment.type !== ClinicalAppointmentType.health_plan ||
      appointment.insuranceGuides.length === 0 ||
      appointment.procedures.length === 0 ||
      appointment.procedures.some(
        ({ origin }) =>
          origin !== ClinicalAppointmentProcedureOrigin.health_plan,
      )
    ) {
      return {
        ...context,
        state: 'blocked' as const,
        reason: 'unsupported_appointment',
      };
    }
    if (status === dto.targetStatus)
      return { ...context, state: 'unchanged' as const };
    if (!transitions[status].includes(dto.targetStatus)) {
      return {
        ...context,
        state: 'blocked' as const,
        reason: 'manual_status_review',
      };
    }

    const guides = appointment.insuranceGuides.map(({ insuranceGuide }) => ({
      id: insuranceGuide.id,
      number: insuranceGuide.guideNumber,
      status: insuranceGuide.status,
      healthPlan: insuranceGuide.healthPlan,
      procedures: insuranceGuide.procedures,
    }));
    const details = {
      ...context,
      patient: { id: patient.id, name: patient.name },
      professional: healthProfessional,
      scheduledAt,
      endsAt,
      procedures: appointment.procedures.map(({ procedure }) => procedure),
      guides,
    };
    if (dto.targetStatus === ClinicalAppointmentStatus.finished) {
      const problems = guideProblems(appointment);
      if (problems.length)
        return {
          ...details,
          state: 'blocked' as const,
          reason: 'guide_review',
          problems,
        };
    }
    const reviewToken = createHash('sha256')
      .update(
        JSON.stringify([
          dto.sourceRef,
          dto.sourceRevision,
          dto.targetStatus,
          appointment,
        ]),
      )
      .digest('hex');
    return { ...details, state: 'ready' as const, reviewToken };
  }
}
