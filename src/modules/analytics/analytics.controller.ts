import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { AnalyticsService } from './analytics.service';

@ApiTags('analytics')
@ApiBearerAuth()
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('overview')
  @RequirePermissions('analytics:read')
  overview(@CurrentUser() user: AuthUser) {
    return this.analyticsService.overview(user);
  }

  @Get('security')
  @RequirePermissions('auth:report:read')
  security(@CurrentUser() user: AuthUser) {
    return this.analyticsService.security(user.organizationId, user);
  }
}
