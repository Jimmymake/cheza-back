import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { OutboxModule } from '@/modules/outbox/outbox.module';
import { DepartmentsController } from './departments.controller';
import { EmployeesController } from './employees.controller';
import { EmployeesService } from './employees.service';

@Module({
  imports: [AuditModule, OutboxModule],
  controllers: [EmployeesController, DepartmentsController],
  providers: [EmployeesService],
  exports: [EmployeesService],
})
export class EmployeesModule {}
