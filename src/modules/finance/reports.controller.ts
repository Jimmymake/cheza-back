import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProduces, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { FinanceSummaryQueryDto } from './dto/report.dto';
import { FinanceReportsService } from './reports.service';

@ApiTags('finance')
@ApiBearerAuth()
@Controller('finance/reports')
export class FinanceReportsController {
  constructor(private readonly reportsService: FinanceReportsService) {}

  @Get('summary')
  @RequirePermissions('finance:report:read')
  summary(
    @Query() query: FinanceSummaryQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.reportsService.summary(user.organizationId, query.year);
  }

  @Get('payroll-runs/:id/departments')
  @RequirePermissions('finance:report:read')
  byDepartment(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.reportsService.byDepartment(user.organizationId, id);
  }

  @Get('payroll-runs/:id/export')
  @RequirePermissions('finance:report:export')
  @ApiProduces('text/csv')
  async exportRun(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Res() response: Response,
  ) {
    const { filename, csv } = await this.reportsService.exportRun(id, user);
    response
      .status(200)
      .set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      })
      .send(csv);
  }
}
