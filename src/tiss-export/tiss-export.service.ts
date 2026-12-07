import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BillingBatchStatus,
  ClinicalAppointmentStatus,
  TissGuideType,
} from '@prisma/client';
import { isBrazilianUf } from '../common/brazilian-uf';
import { isTissVersion } from '../common/tiss-version';
import { decimalToNumber } from '../finance/money';
import { PrismaService } from '../prisma/prisma.service';
import { TISS_PARTICIPATION_DEGREE_DEFAULT } from './tiss-constants';
import { splitProcedureExecutions } from './tiss-session-lines';
import { buildExportFiles } from './tiss-xml.builder';
import { formatDateOnly, formatYmdSaoPaulo } from './tiss-xml';
import { zipStore } from './tiss-zip';
import type {
  TissGuideData,
  TissProcedureItem,
  TissProfessionalData,
} from './tiss-export.types';

export type TissExportDownload = {
  filename: string;
  contentType: string;
  buffer: Buffer;
};

@Injectable()
export class TissExportService {
  constructor(private readonly prisma: PrismaService) {}

  async exportBatch(id: number): Promise<TissExportDownload> {
    const batch = await this.prisma.billingBatch.findUnique({
      where: { id },
      include: {
        healthPlan: true,
        guides: {
          include: {
            insuranceGuide: {
              include: {
                patient: {
                  include: {
                    insuranceCards: true,
                  },
                },
                healthProfessional: true,
                procedures: {
                  include: {
                    procedure: {
                      include: {
                        healthPlanPrices: true,
                        specialty: true,
                      },
                    },
                  },
                },
                clinicalAppointmentGuides: {
                  include: { clinicalAppointment: true },
                },
                appointmentProcedures: {
                  where: {
                    clinicalAppointment: {
                      status: ClinicalAppointmentStatus.finished,
                    },
                  },
                  select: {
                    procedureId: true,
                    clinicalAppointment: {
                      select: { scheduledAt: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!batch) {
      throw new NotFoundException(`Billing batch ${id} not found`);
    }
    if (batch.status === BillingBatchStatus.cancelled) {
      throw new BadRequestException(
        'Cancelled billing batches cannot export TISS XML',
      );
    }

    const clinic = await this.prisma.clinicProfile.findUnique({
      where: { id: 1 },
    });
    const errors: string[] = [];

    const legalName = clinic?.legalName?.trim() ?? '';
    const cnpj = clinic?.cnpj?.replace(/\D/g, '') ?? '';
    const cnes = clinic?.cnes?.replace(/\D/g, '') ?? '';
    if (!legalName) errors.push('Clínica: informe a razão social.');
    if (cnpj.length !== 14) errors.push('Clínica: informe o CNPJ com 14 dígitos.');
    if (cnes.length !== 7) errors.push('Clínica: informe o CNES com 7 dígitos.');

    const registroAns = batch.healthPlan.registroAns?.replace(/\D/g, '') ?? '';
    if (registroAns.length !== 6) {
      errors.push('Plano: informe o registro ANS com 6 dígitos.');
    }
    const tissVersion = batch.healthPlan.tissVersion;
    if (!isTissVersion(tissVersion)) {
      errors.push('Plano: versão TISS inválida.');
    }

    const guides: TissGuideData[] = [];
    for (const batchGuide of batch.guides) {
      const guide = batchGuide.insuranceGuide;
      const label = guide.guideNumber?.trim() || `#${guide.id}`;
      const kind = this.resolveGuideKind(guide, errors, label);
      const guideNumber = guide.guideNumber?.trim() ?? '';
      if (!guideNumber) {
        errors.push(`Guia ${label}: informe o número da guia do prestador.`);
      }

      const card = guide.patient.insuranceCards.find(
        (item) => item.healthPlanId === batch.healthPlanId,
      );
      const cardNumber = card?.cardNumber.trim() ?? '';
      if (!cardNumber) {
        errors.push(`Guia ${label}: paciente sem carteira deste plano.`);
      }

      const mapped = this.mapProfessional(guide.healthProfessional, errors, label, kind);
      const storedCbos = guide.executorCbosCode?.replace(/\D/g, '') ?? '';
      const cbosCode =
        storedCbos.length === 6
          ? storedCbos
          : this.resolveGuideCbos(guide.procedures, errors, label);
      const professional = { ...mapped, cbosCode };
      const requester = this.mapRequester(guide, errors, label, kind);

      const used = guide.procedures.filter((item) => item.usedQuantity > 0);
      if (used.length === 0) {
        errors.push(`Guia ${label}: nenhum procedimento com quantidade utilizada.`);
      }
      if (kind === TissGuideType.consulta && used.length > 1) {
        errors.push(
          `Guia ${label}: guia de consulta deve ter exatamente um procedimento.`,
        );
      }

      const attendanceDate = this.attendanceDate(guide);
      const sessions = guide.appointmentProcedures ?? [];
      const procedures = used.flatMap((item) => {
        const tissCode =
          item.procedure.healthPlanPrices
            .find((price) => price.healthPlanId === batch.healthPlanId)
            ?.tissCode.trim() ?? '';
        if (!tissCode) {
          errors.push(
            `Guia ${label}: procedimento ${item.procedure.name} sem código TISS neste plano.`,
          );
        }
        const sessionDates = sessions
          .filter((session) => session.procedureId === item.procedureId)
          .map((session) =>
            formatYmdSaoPaulo(session.clinicalAppointment.scheduledAt),
          );
        return splitProcedureExecutions({
          quantity: item.usedQuantity,
          sessionDates,
          fallbackDate: attendanceDate,
          splitBySession: kind === TissGuideType.sp_sadt,
        }).map(
          (line): TissProcedureItem => ({
            tissCode,
            description: item.procedure.name,
            quantity: line.quantity,
            unitValue: decimalToNumber(item.value),
            executionDate: line.executionDate,
          }),
        );
      });
      procedures.sort(
        (left, right) =>
          left.executionDate.localeCompare(right.executionDate) ||
          left.tissCode.localeCompare(right.tissCode),
      );

      guides.push({
        id: guide.id,
        kind: kind ?? TissGuideType.sp_sadt,
        guideNumber,
        operatorGuideNumber: guide.operatorGuideNumber?.trim() || null,
        cardNumber,
        authorizationDate: formatDateOnly(guide.authorizationDate),
        authorizationPassword: guide.authorizationPassword?.trim() || null,
        expirationDate: guide.expirationDate
          ? formatDateOnly(guide.expirationDate)
          : '',
        attendanceDate,
        participationDegree:
          guide.participationDegree ?? TISS_PARTICIPATION_DEGREE_DEFAULT,
        professional,
        requester,
        procedures,
      });
    }

    if (guides.length === 0) {
      errors.push('O lote não possui guias para exportar.');
    }

    if (errors.length > 0) {
      throw new UnprocessableEntityException(errors);
    }

    const files = buildExportFiles({
      batchNumber: batch.batchNumber,
      sequencialTransacao: String(batch.id).slice(0, 12),
      generatedAt: new Date(),
      clinic: { legalName, cnpj, cnes },
      plan: {
        registroAns,
        providerCode: batch.healthPlan.providerCode?.trim() || null,
        tissVersion,
      },
      guides,
    });

    if (files.length === 1) {
      const file = files[0]!;
      return {
        filename: file.filename,
        contentType: 'application/xml; charset=utf-8',
        buffer: Buffer.from(file.xml, 'utf8'),
      };
    }

    return {
      filename: `lote-${batch.batchNumber.replaceAll(/[^a-zA-Z0-9._-]/g, '_')}-tiss.zip`,
      contentType: 'application/zip',
      buffer: zipStore(
        files.map((file) => ({
          name: file.filename,
          data: Buffer.from(file.xml, 'utf8'),
        })),
      ),
    };
  }

  private resolveGuideKind(
    guide: {
      id: number;
      tissGuideType: TissGuideType | null;
      procedures: Array<{ procedure: { tissGuideType: TissGuideType } }>;
    },
    errors: string[],
    label: string,
  ): TissGuideType | null {
    const types = new Set(guide.procedures.map((item) => item.procedure.tissGuideType));
    if (types.size !== 1) {
      errors.push(
        `Guia ${label}: misture procedimentos de consulta e SP-SADT em guias distintas.`,
      );
      return guide.tissGuideType;
    }
    return [...types][0] ?? guide.tissGuideType;
  }

  private mapProfessional(
    professional: {
      name: string;
      councilType: TissProfessionalData['councilType'];
      councilNumber: string;
      councilUf: string | null;
      cpf?: string | null;
    },
    errors: string[],
    label: string,
    kind: TissGuideType | null,
  ): Omit<TissProfessionalData, 'cbosCode'> {
    const councilUf = professional.councilUf?.trim().toUpperCase() ?? '';
    const cpf = professional.cpf?.replace(/\D/g, '') ?? '';
    if (!isBrazilianUf(councilUf)) {
      errors.push(`Guia ${label}: informe a UF do conselho do profissional.`);
    }
    if (kind === TissGuideType.sp_sadt && cpf.length !== 11) {
      errors.push(`Guia ${label}: informe o CPF do profissional.`);
    }
    return {
      name: professional.name,
      councilType: professional.councilType,
      councilNumber: professional.councilNumber.trim(),
      councilUf,
      cpf,
    };
  }

  private mapRequester(
    guide: {
      requesterName: string | null;
      requesterCouncilType: TissProfessionalData['councilType'] | null;
      requesterCouncilNumber: string | null;
      requesterCouncilUf: string | null;
      requesterCbosCode: string | null;
    },
    errors: string[],
    label: string,
    kind: TissGuideType | null,
  ): TissProfessionalData | null {
    if (kind !== TissGuideType.sp_sadt) return null;
    const name = guide.requesterName?.trim() ?? '';
    const councilNumber = guide.requesterCouncilNumber?.trim() ?? '';
    const councilUf = guide.requesterCouncilUf?.trim().toUpperCase() ?? '';
    const cbosCode = guide.requesterCbosCode?.replace(/\D/g, '') ?? '';
    if (
      !name ||
      !guide.requesterCouncilType ||
      !councilNumber ||
      !isBrazilianUf(councilUf) ||
      cbosCode.length !== 6
    ) {
      errors.push(
        `Guia ${label}: informe o profissional solicitante (nome, conselho, número, UF e CBOS).`,
      );
      return null;
    }
    return {
      name,
      councilType: guide.requesterCouncilType,
      councilNumber,
      councilUf,
      cbosCode,
      cpf: '',
    };
  }

  private resolveGuideCbos(
    procedures: Array<{
      procedure: {
        specialty?: { id: number; name: string; cbosCode: string | null } | null;
      };
    }>,
    errors: string[],
    label: string,
  ): string {
    if (procedures.length === 0) return '';
    const specialties = new Map<number, { name: string; cbosCode: string | null }>();
    for (const item of procedures) {
      const specialty = item.procedure.specialty;
      if (!specialty) {
        errors.push(
          `Guia ${label}: informe o CBO-S da especialidade do procedimento (6 dígitos).`,
        );
        return '';
      }
      specialties.set(specialty.id, specialty);
    }
    if (specialties.size !== 1) {
      errors.push(
        `Guia ${label}: procedimentos de especialidades diferentes devem ficar em guias distintas.`,
      );
      return '';
    }
    const specialty = [...specialties.values()][0]!;
    const cbosCode = specialty.cbosCode?.replace(/\D/g, '') ?? '';
    if (cbosCode.length !== 6) {
      errors.push(
        `Guia ${label}: informe o CBO-S da especialidade ${specialty.name} (6 dígitos).`,
      );
    }
    return cbosCode;
  }

  private attendanceDate(guide: {
    authorizationDate: Date;
    clinicalAppointmentGuides: Array<{
      clinicalAppointment: { scheduledAt: Date };
    }>;
  }): string {
    const dates = guide.clinicalAppointmentGuides.map(
      (item) => item.clinicalAppointment.scheduledAt,
    );
    if (dates.length === 0) {
      return formatDateOnly(guide.authorizationDate);
    }
    const latest = dates.reduce((max, current) =>
      current > max ? current : max,
    );
    return formatYmdSaoPaulo(latest);
  }
}
