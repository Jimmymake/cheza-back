import { Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { AttendanceService } from './attendance.service';
import {
  MarkRegisterDto,
  RegisterQueryDto,
  SummaryQueryDto,
} from './dto/attendance.dto';

/** The daily staff register, marked by a supervisor each morning. */
@ApiTags('attendance')
@ApiBearerAuth()
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get()
  @RequirePermissions('attendance:read')
  register(@Query() query: RegisterQueryDto, @CurrentUser() user: AuthUser) {
    return this.attendance.register(query.date, user);
  }

  @Get('summary')
  @RequirePermissions('attendance:read')
  summary(@Query() query: SummaryQueryDto, @CurrentUser() user: AuthUser) {
    return this.attendance.summary(query.from, query.to, user);
  }

  @Put()
  @RequirePermissions('attendance:manage')
  mark(@Body() dto: MarkRegisterDto, @CurrentUser() user: AuthUser) {
    return this.attendance.mark(dto, user);
  }
}
