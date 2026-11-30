import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { EmployeesService } from './employees.service';
import { CreateDepartmentDto } from './dto/create-department.dto';

@ApiTags('departments')
@ApiBearerAuth()
@Controller('departments')
export class DepartmentsController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Get()
  @RequirePermissions('department:read')
  list(@CurrentUser() user: AuthUser) {
    return this.employeesService.listDepartments(user.organizationId);
  }

  @Post()
  @RequirePermissions('department:manage')
  create(@Body() dto: CreateDepartmentDto, @CurrentUser() user: AuthUser) {
    return this.employeesService.createDepartment(dto, user);
  }
}
