import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';
import { FinanceReportsController } from './reports.controller';
import { FinanceReportsService } from './reports.service';
import { SalariesController } from './salaries.controller';
import { SalariesService } from './salaries.service';

@Module({
  imports: [AuditModule],
  controllers: [
    SalariesController,
    PayrollController,
    FinanceReportsController,
  ],
  providers: [SalariesService, PayrollService, FinanceReportsService],
})
export class FinanceModule {}
