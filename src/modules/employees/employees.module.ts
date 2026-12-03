import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { InvitationsModule } from '@/modules/invitations/invitations.module';
import { OutboxModule } from '@/modules/outbox/outbox.module';
import { RbacModule } from '@/modules/rbac/rbac.module';
import { DepartmentsController } from './departments.controller';
import { DesignationsController } from './designations.controller';
import { DesignationsService } from './designations.service';
import { EmployeesController } from './employees.controller';
import { EmployeesService } from './employees.service';

@Module({
  imports: [AuditModule, OutboxModule, InvitationsModule, RbacModule],
  controllers: [EmployeesController, DepartmentsController, DesignationsController],
  providers: [EmployeesService, DesignationsService],
  exports: [EmployeesService],
})
export class EmployeesModule {}
