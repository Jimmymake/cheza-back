import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { MailModule } from '@/modules/mail/mail.module';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { PasswordResetController } from './password-reset.controller';

@Module({
  imports: [AuditModule, MailModule],
  controllers: [InvitationsController, PasswordResetController],
  providers: [InvitationsService],
  exports: [InvitationsService],
})
export class InvitationsModule {}
