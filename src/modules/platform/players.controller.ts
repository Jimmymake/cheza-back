import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuditService } from '@/modules/audit/audit.service';
import { AuthUser } from '@/types/auth-user.interface';
import {
  PlayerByPhoneQueryDto,
  REFERRAL_CODE,
  SignupsQueryDto,
} from './dto/player-lookup.dto';
import { PlatformService } from './platform.service';

/**
 * Looks up players on the ChezaScore platform on the caller's behalf. The
 * platform's reply is passed through unchanged. Every lookup is audited.
 */
@ApiTags('players')
@ApiBearerAuth()
@Controller('players')
export class PlayersController {
  constructor(
    private readonly platform: PlatformService,
    private readonly audit: AuditService,
  ) {}

  @Get('by-phone')
  @RequirePermissions('player:read')
  async byPhone(
    @Query() query: PlayerByPhoneQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    const result = await this.platform.findUserByPhone(query.phone);
    await this.logLookup(user, 'phone');
    return { data: result };
  }

  @Get('referrals/:code/owner')
  @RequirePermissions('player:read')
  async referralOwner(@Param('code') code: string, @CurrentUser() user: AuthUser) {
    const result = await this.platform.findReferralCodeOwner(this.code(code));
    await this.logLookup(user, 'referral_owner', code);
    return { data: result };
  }

  @Get('referrals/:code/signups')
  @RequirePermissions('player:read')
  async referralSignups(
    @Param('code') code: string,
    @Query() query: SignupsQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    const result = await this.platform.listSignupsByReferralCode(
      this.code(code),
      query.page,
      query.limit,
    );
    await this.logLookup(user, 'referral_signups', code);
    return { data: result };
  }

  private code(value: string): string {
    if (!REFERRAL_CODE.test(value)) {
      throw new BadRequestException('referral code must be 4-32 letters or digits');
    }
    return value;
  }

  /** Phone numbers are personal data, so they are left out of the audit log. */
  private logLookup(user: AuthUser, by: string, referralCode?: string) {
    return this.audit.log({
      organizationId: user.organizationId,
      actorId: user.userId,
      action: 'player.lookup',
      category: 'player',
      targetType: referralCode ? 'referral_code' : null,
      targetId: referralCode ?? null,
      correlationId: user.requestId,
      metadata: { by },
    });
  }
}
