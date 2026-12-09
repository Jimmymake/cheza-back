import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { MailModule } from '@/modules/mail/mail.module';
import { AttendanceCodeService } from './attendance-code.service';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';
import { OfficeAddressService } from './office-address.service';

/** Self check-in and check-out, the daily register and its summary. */
@Module({
  imports: [AuditModule, MailModule],
  controllers: [AttendanceController],
  providers: [AttendanceService, AttendanceCodeService, OfficeAddressService],
})
export class AttendanceModule {}
