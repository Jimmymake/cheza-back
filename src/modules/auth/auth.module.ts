import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuditModule } from '@/modules/audit/audit.module';
import { OutboxModule } from '@/modules/outbox/outbox.module';
import { MailModule } from '@/modules/mail/mail.module';
import { RbacModule } from '@/modules/rbac/rbac.module';
import { TwoStepService } from './two-step.service';

@Module({
  imports: [AuditModule, OutboxModule, RbacModule, MailModule],
  controllers: [AuthController],
  providers: [AuthService, TwoStepService],
  exports: [AuthService],
})
export class AuthModule {}
