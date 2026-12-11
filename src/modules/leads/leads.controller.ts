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
  maxImportRows,
  LeadIdsQueryDto,
  LeadDaysQueryDto,
  LeadQueryDto,
  LeadTeamQueryDto,
  LeadTeamSettingsDto,
  MoveLeadsDto,
  LeadScheduleDto,
  LeadSummaryQueryDto,
  LogCallDto,
  PerformanceQueryDto,
  PlayersQueryDto,
  ResetFiguresDto,
} from './dto/lead.dto';
import { LeadPerformanceService } from './lead-performance.service';
import { LeadScheduleService } from './lead-schedule.service';
import { periodOf } from './lead-teams';
import { LeadTeamsService } from './lead-teams.service';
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
    private readonly teams: LeadTeamsService,
    private readonly performance: LeadPerformanceService,
    private readonly schedule: LeadScheduleService,
  ) {}

  @Get()
  @RequirePermissions('lead:read')
  findAll(@Query() query: LeadQueryDto, @CurrentUser() user: AuthUser) {
    return this.leads.findAll(query, user);
  }

  /** The days of a month that had numbers given out, for the calendar. */
  @Get('days')
  @RequirePermissions('lead:read')
  days(@Query() query: LeadDaysQueryDto, @CurrentUser() user: AuthUser) {
    return this.leads.days(query, user);
  }

  @Get('summary')
  @RequirePermissions('lead:read')
  summary(@Query() query: LeadSummaryQueryDto, @CurrentUser() user: AuthUser) {
    return this.leads.summary(
      user,
      query.assignedTo,
      periodOf(query.from, query.to),
    );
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

  /** Starts everyone's figures again from now, or undoes that. Nothing is deleted. */
  @Post('performance/reset')
  @RequirePermissions('telemarketing:report:read')
  resetFigures(@Body() dto: ResetFiguresDto, @CurrentUser() user: AuthUser) {
    return this.teams.resetFigures(dto.reset, user);
  }

  /** The caller's own calls, registrations and deposits over a period. */
  @Get('performance/me')
  @RequirePermissions('lead:read')
  myPerformance(
    @Query() query: PerformanceQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.performance.mine(query, user);
  }

  /**
   * The players counted for a person, from their sign-up link and from the
   * numbers they called, each once. A telemarketer gets their own.
   */
  @Get('players')
  @RequirePermissions('lead:read')
  players(@Query() query: PlayersQueryDto, @CurrentUser() user: AuthUser) {
    return this.performance.players(query, user);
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
  getSchedule(@Query() query: LeadTeamQueryDto, @CurrentUser() user: AuthUser) {
    return this.schedule.get(user, query.team);
  }

  @Put('schedule')
  @RequirePermissions('lead:assign')
  setSchedule(
    @Query() query: LeadTeamQueryDto,
    @Body() dto: LeadScheduleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.schedule.update(dto, user, query.team);
  }

  /** The three teams: who is in each and how many numbers wait for them. */
  @Get('teams')
  @RequirePermissions('lead:read:all')
  teamsOverview(@CurrentUser() user: AuthUser) {
    return this.teams.overview(user);
  }

  /** Days without a deposit before a player goes to Retention. Super Admin only. */
  @Put('teams/settings')
  @RequirePermissions('lead:read:all')
  setTeamSettings(
    @Body() dto: LeadTeamSettingsDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.teams.updateSettings(dto, user);
  }

  /** Places numbers in a category by hand, or gives them back to the system. */
  @Post('category')
  @HttpCode(200)
  @RequirePermissions('lead:assign')
  moveCategory(@Body() dto: MoveLeadsDto, @CurrentUser() user: AuthUser) {
    return this.teams.move(dto, user);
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

  /** How many numbers one upload may hold (LEADS_MAX_IMPORT_ROWS). */
  @Get('import/limit')
  @RequirePermissions('lead:create')
  importLimit() {
    return { maxRows: maxImportRows() };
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
