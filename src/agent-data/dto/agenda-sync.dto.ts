import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsISO8601,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

export class AgendaSyncReviewDto {
  @Matches(/^svappt:v1:[a-f0-9]{64}$/)
  sourceRef!: string;

  @Matches(/^svpatient:v1:[a-f0-9]{64}$/)
  patientRef!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  patientName!: string;

  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/)
  scheduledAt!: string;

  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/)
  endsAt!: string;

  @IsInt()
  @Min(1)
  healthProfessionalId!: number;

  @IsInt()
  @Min(1)
  healthPlanId!: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  procedureIds!: number[];

  @IsOptional()
  @IsInt()
  @Min(1)
  patientId?: number;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  insuranceGuideIds?: number[];

  @IsOptional()
  @IsInt()
  @Min(1)
  existingAppointmentId?: number;
}

export class AgendaSyncCommitDto extends AgendaSyncReviewDto {
  @Matches(/^[a-f0-9]{64}$/)
  reviewToken!: string;
}
