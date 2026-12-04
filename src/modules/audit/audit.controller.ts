import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { AuditService } from './audit.service';
import { AuditQueryDto } from './dto/audit-query.dto';

@ApiTags('audit')
@ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @RequirePermissions('audit:read')
  findAll(@Query() query: AuditQueryDto, @CurrentUser() user: AuthUser) {
    return this.auditService.findAll(
      {
        ...query,
        from: query.fromDate,
        to: query.toDate,
        hideRoutine: query.hideRoutine === 'true',
      },
      user,
    );
  }
}
