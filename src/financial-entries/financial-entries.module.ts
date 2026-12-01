import { Module } from '@nestjs/common';
import { BenefitSubscriptionsModule } from '../benefit-subscriptions/benefit-subscriptions.module';
import { PatientPackagesModule } from '../patient-packages/patient-packages.module';
import { FinancialEntriesController } from './financial-entries.controller';
import { FinancialEntriesService } from './financial-entries.service';
import { FinancialReportService } from './financial-report.service';

@Module({
  imports: [BenefitSubscriptionsModule, PatientPackagesModule],
  controllers: [FinancialEntriesController],
  providers: [FinancialEntriesService, FinancialReportService],
})
export class FinancialEntriesModule {}
