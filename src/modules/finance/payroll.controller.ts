import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { CreatePayrollRunDto, PayrollRunQueryDto } from './dto/payroll.dto';
import { PayrollService } from './payroll.service';

@ApiTags('finance')
@ApiBearerAuth()
@Controller('payroll/runs')
export class PayrollController {
  constructor(private readonly payrollService: PayrollService) {}

  @Get()
  @RequirePermissions('payroll:read')
  findAll(@Query() query: PayrollRunQueryDto, @CurrentUser() user: AuthUser) {
    return this.payrollService.findAll(user.organizationId, query);
  }

  @Post()
  @RequirePermissions('payroll:run')
  create(@Body() dto: CreatePayrollRunDto, @CurrentUser() user: AuthUser) {
    return this.payrollService.create(dto, user);
  }

  @Get(':id')
  @RequirePermissions('payroll:read')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.payrollService.findOne(user.organizationId, id);
  }

  @Post(':id/recalculate')
  @HttpCode(200)
  @RequirePermissions('payroll:run')
  recalculate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.payrollService.recalculate(id, user);
  }

  @Post(':id/finalize')
  @HttpCode(200)
  @RequirePermissions('payroll:run')
  finalize(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.payrollService.finalize(id, user);
  }

  @Post(':id/mark-paid')
  @HttpCode(200)
  @RequirePermissions('payroll:run')
  markPaid(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.payrollService.markPaid(id, user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermissions('payroll:run')
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.payrollService.cancel(id, user);
  }
}
