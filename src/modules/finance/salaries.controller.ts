import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import {
  CreateSalaryDto,
  SalaryEmployeesQueryDto,
  UpdateSalaryDto,
} from './dto/salary.dto';
import { SalariesService } from './salaries.service';

@ApiTags('finance')
@ApiBearerAuth()
@Controller('salaries')
export class SalariesController {
  constructor(private readonly salariesService: SalariesService) {}

  @Get('employees')
  @RequirePermissions('salary:read')
  listEmployees(
    @Query() query: SalaryEmployeesQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.salariesService.listEmployees(query, user);
  }

  @Get('employees/:employeeId')
  @RequirePermissions('salary:read')
  history(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.salariesService.history(employeeId, user);
  }

  @Post()
  @RequirePermissions('salary:manage')
  create(@Body() dto: CreateSalaryDto, @CurrentUser() user: AuthUser) {
    return this.salariesService.create(dto, user);
  }

  @Patch(':id')
  @RequirePermissions('salary:manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSalaryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.salariesService.update(id, dto, user);
  }
}
