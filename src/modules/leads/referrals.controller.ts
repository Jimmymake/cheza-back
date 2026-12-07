import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { ReferralLinkDto } from './dto/lead.dto';
import { ReferralsService } from './referrals.service';

/**
 * ChezaScore sign-up links: a person saves their own, and the sign-ups,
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
  all(@CurrentUser() user: AuthUser) {
    return this.referrals.all(user);
  }

  @Get('me')
  @RequirePermissions('referral:read')
  mine(@CurrentUser() user: AuthUser) {
    return this.referrals.mine(user);
  }

  @Put('me')
  @RequirePermissions('referral:read')
  setMine(@Body() dto: ReferralLinkDto, @CurrentUser() user: AuthUser) {
    return this.referrals.setMine(dto.link, user);
  }
}
