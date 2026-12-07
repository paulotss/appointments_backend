import { InsuranceGuideStatus } from '@prisma/client';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { InsuranceGuideProcedureInputDto } from './insurance-guide-procedure-input.dto';
import { RequesterProfessionalDto } from './requester-professional.dto';
import { TISS_PARTICIPATION_DEGREES } from '../../tiss-export/tiss-constants';

export class CreateInsuranceGuideDto {
  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  healthPlanId!: number;

  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  patientId!: number;

  @ApiProperty({ example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  healthProfessionalId!: number;

  @ApiProperty({
    type: [InsuranceGuideProcedureInputDto],
    example: [{ procedureId: 1, authorizedQuantity: 10, value: 80 }],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => InsuranceGuideProcedureInputDto)
  procedures!: InsuranceGuideProcedureInputDto[];

  @ApiPropertyOptional({
    example: '12345678901234567890',
    description: 'Número da guia do prestador (opcional e único).',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  guideNumber?: string;

  @ApiPropertyOptional({
    example: '000123',
    description: 'Número da guia atribuído pela operadora.',
    type: String,
    nullable: true,
    maxLength: 20,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(20, {
    message: 'O número da guia da operadora deve ter no máximo 20 caracteres.',
  })
  operatorGuideNumber?: string | null;

  @ApiPropertyOptional({
    example: 'ABC123',
    description:
      'Senha de autorizacao da guia (ate 20 caracteres). Enviada no XML TISS de SP/SADT.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  authorizationPassword?: string | null;

  @ApiPropertyOptional({
    example: '12',
    description:
      'Grau de participacao (tabela 35 da ANS). Padrao 12 (clinico). Enviado no XML de SP/SADT.',
    enum: TISS_PARTICIPATION_DEGREES,
  })
  @IsOptional()
  @IsIn(TISS_PARTICIPATION_DEGREES)
  participationDegree?: (typeof TISS_PARTICIPATION_DEGREES)[number];

  @ApiPropertyOptional({
    example: '2026-09-01',
    description:
      'Data de autorizacao da guia (YYYY-MM-DD). Se omitida, usa a data de hoje',
  })
  @IsOptional()
  @IsDateString()
  authorizationDate?: string;

  @ApiPropertyOptional({
    example: '2026-09-12',
    description:
      'Data de validade da guia (YYYY-MM-DD). Se omitida, usa a data de autorizacao + submissionDeadlineDays do plano',
  })
  @IsOptional()
  @IsDateString()
  expirationDate?: string;

  @ApiPropertyOptional({
    enum: InsuranceGuideStatus,
    example: InsuranceGuideStatus.pending,
    default: InsuranceGuideStatus.pending,
    description:
      'pending (pendente), under_analysis (em analise), authorized (autorizada)',
  })
  @IsOptional()
  @IsEnum(InsuranceGuideStatus)
  status?: InsuranceGuideStatus;

  @ApiProperty({
    example: '225125',
    description: 'CBOS do profissional executante, entre os CBOS das especialidades dele.',
  })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'executorCbosCode must have 6 digits' })
  executorCbosCode!: string;

  @ApiPropertyOptional({
    type: RequesterProfessionalDto,
    description: 'Obrigatorio em guias SP/SADT.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RequesterProfessionalDto)
  requester?: RequesterProfessionalDto;

  @ApiPropertyOptional({
    description:
      'Quando verdadeiro, grava o solicitante para reutilizar nas proximas autorizacoes.',
  })
  @IsOptional()
  @IsBoolean()
  saveRequesterForNextAuthorizations?: boolean;
}
