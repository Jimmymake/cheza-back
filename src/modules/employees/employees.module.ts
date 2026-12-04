import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { MailModule } from '@/modules/mail/mail.module';
import { InvitationsModule } from '@/modules/invitations/invitations.module';
import { OutboxModule } from '@/modules/outbox/outbox.module';
import { RbacModule } from '@/modules/rbac/rbac.module';
import { DepartmentsController } from './departments.controller';
import { DesignationsController } from './designations.controller';
import { DeleteVerificationService } from './delete-verification.service';
import { DesignationsService } from './designations.service';
import { EmployeesController } from './employees.controller';
import { EmployeesService } from './employees.service';

@Module({
  imports: [AuditModule, OutboxModule, InvitationsModule, RbacModule, MailModule],
  controllers: [EmployeesController, DepartmentsController, DesignationsController],
  providers: [EmployeesService, DesignationsService, DeleteVerificationService],
  exports: [EmployeesService],
})
export class EmployeesModule {}
