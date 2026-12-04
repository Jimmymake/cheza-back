import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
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
import { EmployeesService } from './employees.service';
import { DeleteEmployeeDto } from './dto/delete-employee.dto';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { EmployeeQueryDto } from './dto/employee-query.dto';

@ApiTags('employees')
@ApiBearerAuth()
@Controller('employees')
export class EmployeesController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Get()
  @RequirePermissions('employee:read')
  findAll(@Query() query: EmployeeQueryDto, @CurrentUser() user: AuthUser) {
    return this.employeesService.findAll(user.organizationId, query);
  }

  @Post()
  @RequirePermissions('employee:create')
  create(@Body() dto: CreateEmployeeDto, @CurrentUser() user: AuthUser) {
    return this.employeesService.create(dto, user);
  }

  @Post(':id/invitation')
  @RequirePermissions('employee:update')
  resendInvitation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.employeesService.resendInvitation(id, user);
  }

  @Get(':id')
  @RequirePermissions('employee:read')
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.employeesService.findOne(user.organizationId, id);
  }

  @Patch(':id')
  @RequirePermissions('employee:update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEmployeeDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.employeesService.update(id, dto, user);
  }

  /** Emails the caller the code that `DELETE /employees/:id` requires. */
  @Post(':id/delete-code')
  @HttpCode(200)
  @RequirePermissions('employee:delete')
  sendDeleteCode(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.employeesService.sendDeleteCode(id, user);
  }

  @Delete(':id')
  @RequirePermissions('employee:delete')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DeleteEmployeeDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.employeesService.remove(id, dto.code, user);
  }
}
