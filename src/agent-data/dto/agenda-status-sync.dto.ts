import { PickType } from '@nestjs/swagger';
import { ClinicalAppointmentStatus } from '@prisma/client';
import { IsEnum, IsISO8601, Matches } from 'class-validator';
import { AgendaSyncReviewDto } from './agenda-sync.dto';

export class AgendaStatusDayDto {
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;
}

export class AgendaStatusReviewDto extends PickType(AgendaSyncReviewDto, [
  'sourceRef',
  'patientRef',
  'scheduledAt',
  'endsAt',
] as const) {
  @Matches(/^[a-f0-9]{64}$/)
  sourceRevision!: string;

  @IsEnum(ClinicalAppointmentStatus)
  targetStatus!: ClinicalAppointmentStatus;
}

export class AgendaStatusCommitDto extends AgendaStatusReviewDto {
  @Matches(/^[a-f0-9]{64}$/)
  reviewToken!: string;
}
