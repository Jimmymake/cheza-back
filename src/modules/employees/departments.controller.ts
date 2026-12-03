import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { EmployeesService } from './employees.service';

/** Departments are a fixed list (see default-departments.ts), so read-only. */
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
}
