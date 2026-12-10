import {
  Body,
  Controller,
  Delete,
  Get,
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
import { PerformanceQueryDto, ReferralLinkDto } from './dto/lead.dto';
import { periodOf } from './lead-teams';
import { ReferralsService } from './referrals.service';

/**
 * ChezaScore sign-up links: a person saves their own, one or several, and the sign-ups,
 * deposits and withdrawals it brings in are counted for them.
 */
@ApiTags('referrals')
@ApiBearerAuth()
@Controller('referrals')
export class ReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  /** Everyone's links, for the people who oversee the team. */
  @Get()
  @RequirePermissions('referral:read:all')
  all(@Query() query: PerformanceQueryDto, @CurrentUser() user: AuthUser) {
    return this.referrals.all(user, periodOf(query.from, query.to));
  }

  @Get('me')
  @RequirePermissions('referral:read')
  mine(@Query() query: PerformanceQueryDto, @CurrentUser() user: AuthUser) {
    return this.referrals.mine(user, periodOf(query.from, query.to));
  }

  /** Adds one more link; the ones already saved stay. */
  @Post('me')
  @RequirePermissions('referral:read')
  addMine(@Body() dto: ReferralLinkDto, @CurrentUser() user: AuthUser) {
    return this.referrals.addMine(dto.link, user);
  }

  /** The older way to save a link. It adds too, and replaces nothing. */
  @Put('me')
  @RequirePermissions('referral:read')
  setMine(@Body() dto: ReferralLinkDto, @CurrentUser() user: AuthUser) {
    return this.referrals.addMine(dto.link, user);
  }

  @Delete('me/:id')
  @RequirePermissions('referral:read')
  removeMine(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.referrals.removeMine(id, user);
  }
}
