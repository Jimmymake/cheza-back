import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';

/** The daily staff register and its monthly summary. */
@Module({
  imports: [AuditModule],
  controllers: [AttendanceController],
  providers: [AttendanceService],
})
export class AttendanceModule {}
