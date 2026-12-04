import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { PlatformModule } from '@/modules/platform/platform.module';
import { LeadTrackingService } from './lead-tracking.service';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';

/** Telemarketing numbers, call reports, and ChezaScore tracking. */
@Module({
  imports: [AuditModule, PlatformModule],
  controllers: [LeadsController],
  providers: [LeadsService, LeadTrackingService],
  exports: [LeadsService],
})
export class LeadsModule {}
