import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { AnalyticsService } from './analytics.service';
import {
  OVERVIEW_PERIODS,
  OVERVIEW_SCOPES,
  OverviewQueryDto,
} from './dto/overview-query.dto';

@ApiTags('analytics')
@ApiBearerAuth()
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('overview')
  @RequirePermissions('analytics:read')
  @ApiQuery({ name: 'period', enum: OVERVIEW_PERIODS, required: false })
  @ApiQuery({ name: 'scope', enum: OVERVIEW_SCOPES, required: false })
  overview(@CurrentUser() user: AuthUser, @Query() query: OverviewQueryDto) {
    return this.analyticsService.overview(
      user,
      query.period ?? 'month',
      query.scope ?? 'organization',
    );
  }

  @Get('security')
  @RequirePermissions('auth:report:read')
  security(@CurrentUser() user: AuthUser) {
    return this.analyticsService.security(user.organizationId, user);
  }
}
