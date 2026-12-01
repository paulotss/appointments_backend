import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Prisma, UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { STAFF_ROLES } from '../auth/roles';
import { BenefitSubscriptionsService } from '../benefit-subscriptions/benefit-subscriptions.service';
import { ReceiveBenefitSubscriptionDto } from '../benefit-subscriptions/dto/create-benefit-subscription.dto';
import { CreatePatientPackageDto } from '../patient-packages/dto/create-patient-package.dto';
import { PatientPackagesService } from '../patient-packages/patient-packages.service';

import {
  CreatePrivateFinancialEntryDto,
  ListFinancialEntriesQueryDto,
  ReceiveBenefitInstallmentDto,
} from './dto/financial-entry.dto';
import { FinancialReportDto } from './dto/financial-report.dto';
import { FinancialEntriesService } from './financial-entries.service';
import { FinancialReportService } from './financial-report.service';

@ApiTags('financial-entries')
@Roles(...STAFF_ROLES)
@Controller('financial-entries')
export class FinancialEntriesController {
  constructor(
    private readonly financialEntriesService: FinancialEntriesService,
    private readonly financialReportService: FinancialReportService,
    private readonly patientPackagesService: PatientPackagesService,
    private readonly benefitSubscriptionsService: BenefitSubscriptionsService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Registrar pagamento de procedimento particular',
    description:
      'Gera a entrada ja paga a partir dos procedimentos avulsos de um agendamento particular ou misto finished. Itens de pacote nao sao cobrados. discountAmount e surchargeAmount sao opcionais.',
  })
  create(@Body() dto: CreatePrivateFinancialEntryDto) {
    return this.record(
      dto.receiptRequestId,
      () => this.financialEntriesService.createPrivateEntry(dto),
      (entry) => entry.clinicalAppointmentId === dto.clinicalAppointmentId,
    );
  }

  @Post('package')
  receivePackage(@Body() dto: CreatePatientPackageDto) {
    return this.recordPurchase(
      dto.receiptRequestId,
      () => this.patientPackagesService.create(dto),
      (entry) =>
        entry.patientPackage?.patientId === dto.patientId &&
        entry.patientPackage.packageId === dto.packageId,
    );
  }

  @Post('subscription')
  receiveSubscription(
    @Body() { payment, ...subscription }: ReceiveBenefitSubscriptionDto,
  ) {
    return this.recordPurchase(
      payment.receiptRequestId,
      () => this.benefitSubscriptionsService.create(subscription, payment),
      (entry) =>
        entry.benefitSubscription?.patientId === subscription.patientId &&
        entry.benefitSubscription.planId === subscription.planId,
    );
  }

  @Get()
  @ApiOperation({
    summary: 'Listar entradas financeiras',
    description:
      'Filtros: type, status, from, to. Paginado com page/limit. counts traz amount e receivedAmount do filtro.',
  })
  findAll(@Query() query: ListFinancialEntriesQueryDto) {
    return this.financialEntriesService.findAll(query);
  }

  @Get('report')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Consultar relatório financeiro' })
  report(@Query() query: FinancialReportDto) {
    return this.financialReportService.getReport(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Buscar entrada financeira por id' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.financialEntriesService.findOne(id);
  }

  @Post(':id/receive')
  @ApiOperation({
    summary: 'Receber parcela pendente do cartão',
    description: 'Marca a parcela como paga pelo valor integral.',
  })
  @ApiParam({ name: 'id', example: 1 })
  receive(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReceiveBenefitInstallmentDto,
  ) {
    return this.record(
      dto.receiptRequestId,
      () => this.financialEntriesService.receiveBenefitInstallment(id, dto),
      (entry) => entry.id === id,
    );
  }

  private recordPurchase(
    requestId: string | undefined,
    create: () => Promise<unknown>,
    matches: (entry: Receipt) => boolean,
  ) {
    if (!requestId)
      throw new BadRequestException('Informe o identificador do recebimento.');
    return this.record(
      requestId,
      async () => {
        await create();
        return this.financialEntriesService.findReceipt(requestId);
      },
      matches,
    );
  }

  private async record<T>(
    requestId: string | undefined,
    create: () => Promise<T>,
    matches: (entry: Receipt) => boolean,
  ) {
    const findExisting = async () => {
      if (!requestId) return null;
      const entry = await this.financialEntriesService.findReceipt(requestId);
      if (entry && !matches(entry)) {
        throw new ConflictException(
          'Identificador já utilizado para outra cobrança.',
        );
      }
      return entry;
    };
    const existing = await findExisting();
    if (existing) return existing;
    try {
      return await create();
    } catch (error) {
      const replay = await findExisting();
      if (replay) return replay;
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2002' || error.code === 'P2025')
      ) {
        throw new ConflictException(
          'A cobrança foi alterada. Atualize a página.',
        );
      }
      throw error;
    }
  }
}

type Receipt = NonNullable<
  Awaited<ReturnType<FinancialEntriesService['findReceipt']>>
>;
