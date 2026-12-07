import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import {
  AssignLeadsDto,
  DeleteLeadsDto,
  ImportLeadsDto,
  LeadIdsQueryDto,
  LeadQueryDto,
  LeadScheduleDto,
  LeadSummaryQueryDto,
  LogCallDto,
  PerformanceQueryDto,
} from './dto/lead.dto';
import { LeadPerformanceService } from './lead-performance.service';
import { LeadScheduleService } from './lead-schedule.service';
import { LeadTrackingService } from './lead-tracking.service';
import { LeadsService } from './leads.service';

/**
 * Phone numbers for the telemarketing team. The Lead Telemarketer uploads and
 * hands them out; telemarketers see their own and report each call.
 */
@ApiTags('leads')
@ApiBearerAuth()
@Controller('leads')
export class LeadsController {
  constructor(
    private readonly leads: LeadsService,
    private readonly tracking: LeadTrackingService,
    private readonly performance: LeadPerformanceService,
    private readonly schedule: LeadScheduleService,
  ) {}

  @Get()
  @RequirePermissions('lead:read')
  findAll(@Query() query: LeadQueryDto, @CurrentUser() user: AuthUser) {
    return this.leads.findAll(query, user);
  }

  @Get('summary')
  @RequirePermissions('lead:read')
  summary(@Query() query: LeadSummaryQueryDto, @CurrentUser() user: AuthUser) {
    return this.leads.summary(user, query.assignedTo);
  }

  /** Ids of the first `take` numbers in a filtered list, for ticking many at once. */
  @Get('ids')
  @RequirePermissions('lead:assign')
  ids(@Query() query: LeadIdsQueryDto, @CurrentUser() user: AuthUser) {
    return this.leads.firstIds(query, query.take, user);
  }

  @Get('team')
  @RequirePermissions('lead:read:all')
  team(@CurrentUser() user: AuthUser) {
    return this.leads.team(user);
  }

  /** What the team did over a period, per person and per day. */
  @Get('performance')
  @RequirePermissions('telemarketing:report:read')
  teamPerformance(
    @Query() query: PerformanceQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.performance.team(query, user);
  }

  /** One person's calls, registrations and deposits over a period. */
  @Get('performance/:userId')
  @RequirePermissions('telemarketing:report:read')
  personPerformance(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query() query: PerformanceQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.performance.person(userId, query, user);
  }

  /** The daily hand-out of unassigned numbers, and when it last ran. */
  @Get('schedule')
  @RequirePermissions('lead:assign')
  getSchedule(@CurrentUser() user: AuthUser) {
    return this.schedule.get(user);
  }

  @Put('schedule')
  @RequirePermissions('lead:assign')
  setSchedule(@Body() dto: LeadScheduleDto, @CurrentUser() user: AuthUser) {
    return this.schedule.update(dto, user);
  }

  /** Whether ChezaScore tracking is set up, and when it last ran. */
  @Get('tracking')
  @RequirePermissions('lead:read:all')
  trackingStatus() {
    return this.tracking.status();
  }

  /** Checks ChezaScore for registrations and deposits now instead of waiting. */
  @Post('tracking/run')
  @HttpCode(200)
  @RequirePermissions('lead:read:all')
  runTracking() {
    return this.tracking.run();
  }

  @Post('import')
  @HttpCode(200)
  @RequirePermissions('lead:create')
  import(@Body() dto: ImportLeadsDto, @CurrentUser() user: AuthUser) {
    return this.leads.import(dto, user);
  }

  @Post('assign')
  @HttpCode(200)
  @RequirePermissions('lead:assign')
  assign(@Body() dto: AssignLeadsDto, @CurrentUser() user: AuthUser) {
    return this.leads.assign(dto, user);
  }

  /** Removes the listed numbers, or every number, in one go. */
  @Post('delete')
  @HttpCode(200)
  @RequirePermissions('lead:delete:all')
  removeMany(@Body() dto: DeleteLeadsDto, @CurrentUser() user: AuthUser) {
    return this.leads.removeMany(dto, user);
  }

  @Get(':id')
  @RequirePermissions('lead:read')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.leads.findOne(id, user);
  }

  @Post(':id/calls')
  @RequirePermissions('call:create')
  async logCall(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LogCallDto,
    @CurrentUser() user: AuthUser,
  ) {
    const saved = await this.leads.logCall(id, dto, user);
    // The caller does not say who is registered; ChezaScore is asked now.
    const found = await this.tracking.checkLead(id);
    return found === 'skipped' || found === 'none'
      ? saved
      : this.leads.findOne(id, user);
  }

  @Delete(':id')
  @RequirePermissions('lead:delete')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.leads.remove(id, user);
  }
}
