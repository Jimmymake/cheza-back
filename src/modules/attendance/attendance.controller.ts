import { AllowBeforeCheckIn } from '@/common/decorators/allow-before-check-in.decorator';
import { Body, Controller, Get, Ip, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { AttendanceService } from './attendance.service';
import {
  AttendanceSettingsDto,
  CheckCodeDto,
  CheckDto,
  CorrectAttendanceDto,
  OfficeAddressDto,
  RegisterQueryDto,
  SetShiftDto,
  SummaryQueryDto,
} from './dto/attendance.dto';

/**
 * Attendance: everyone checks themselves in and out with a code from their
 * email; supervisors and finance read the register and correct mistakes.
 */
@ApiTags('attendance')
@ApiBearerAuth()
@AllowBeforeCheckIn()
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Get()
  @RequirePermissions('attendance:read')
  register(@Query() query: RegisterQueryDto, @CurrentUser() user: AuthUser) {
    return this.attendance.register(query.date, user);
  }

  /** The caller's own day. Everyone has it: checking in needs no permission. */
  @Get('me')
  me(@CurrentUser() user: AuthUser, @Ip() ip: string) {
    return this.attendance.me(user, ip);
  }

  /** Emails the code for checking in or out. */
  @Post('me/code')
  code(
    @Body() dto: CheckCodeDto,
    @CurrentUser() user: AuthUser,
    @Ip() ip: string,
  ) {
    return this.attendance.requestCode(dto.action, user, ip);
  }

  /** Checks in or out with the code from the email. */
  @Post('me/check')
  check(
    @Body() dto: CheckDto,
    @CurrentUser() user: AuthUser,
    @Ip() ip: string,
  ) {
    return this.attendance.check(dto.action, dto.code, user, ip);
  }

  @Get('summary')
  @RequirePermissions('attendance:read')
  summary(@Query() query: SummaryQueryDto, @CurrentUser() user: AuthUser) {
    return this.attendance.summary(query.from, query.to, user);
  }

  @Get('settings')
  @RequirePermissions('attendance:read')
  settings(@CurrentUser() user: AuthUser, @Ip() ip: string) {
    return this.attendance.getSettings(user, ip);
  }

  @Put('settings')
  @RequirePermissions('attendance:manage')
  updateSettings(
    @Body() dto: AttendanceSettingsDto,
    @CurrentUser() user: AuthUser,
    @Ip() ip: string,
  ) {
    return this.attendance.updateSettings(dto, user, ip);
  }

  /** Accepts, or dismisses, an address people were turned away from. */
  @Post('settings/office-address')
  @RequirePermissions('attendance:manage')
  decideAddress(
    @Body() dto: OfficeAddressDto,
    @CurrentUser() user: AuthUser,
    @Ip() ip: string,
  ) {
    return this.attendance.decideAddress(dto, user, ip);
  }

  /** A supervisor corrects one person's day. */
  @Put('correct')
  @RequirePermissions('attendance:manage')
  correct(@Body() dto: CorrectAttendanceDto, @CurrentUser() user: AuthUser) {
    return this.attendance.correct(dto, user);
  }

  @Put('shift')
  @RequirePermissions('attendance:manage')
  setShift(@Body() dto: SetShiftDto, @CurrentUser() user: AuthUser) {
    return this.attendance.setShift(dto, user);
  }
}
