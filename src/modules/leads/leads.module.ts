import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { PlatformModule } from '@/modules/platform/platform.module';
import { LeadPerformanceService } from './lead-performance.service';
import { LeadScheduleService } from './lead-schedule.service';
import { LeadTeamsService } from './lead-teams.service';
import { LeadTrackingService } from './lead-tracking.service';
import { ReferralsController } from './referrals.controller';
import { ReferralsService } from './referrals.service';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';

/** Telemarketing numbers, call reports, and ChezaScore tracking. */
@Module({
  imports: [AuditModule, PlatformModule],
  controllers: [LeadsController, ReferralsController],
  providers: [
    LeadsService,
    LeadTrackingService,
    LeadPerformanceService,
    LeadScheduleService,
    LeadTeamsService,
    ReferralsService,
  ],
  exports: [LeadsService],
})
export class LeadsModule {}
