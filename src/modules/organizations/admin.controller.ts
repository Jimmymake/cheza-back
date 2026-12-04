import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { OrganizationsService } from './organizations.service';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { AssignRoleDto } from './dto/assign-role.dto';
import { PermissionOverrideDto } from './dto/permission-override.dto';
import { RolePermissionDto } from './dto/role-permission.dto';

@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin')
export class AdminController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Post('organizations')
  @RequirePermissions('organization:manage')
  createOrganization(
    @Body() dto: CreateOrganizationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.create(dto, user);
  }

  @Get('organizations/:orgId/users')
  @RequirePermissions('user:read')
  listUsers(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.listUsers(orgId, user);
  }

  @Get('organizations/:orgId/users/:userId/permissions')
  @RequirePermissions('user:read')
  effectivePermissions(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.effectivePermissions(orgId, userId, user);
  }

  @Post('organizations/:orgId/users/:userId/roles')
  @RequirePermissions('role:assign')
  assignRole(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AssignRoleDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.assignRole(
      orgId,
      userId,
      dto.roleId,
      user,
    );
  }

  @Delete('organizations/:orgId/users/:userId/roles/:roleId')
  @RequirePermissions('role:assign')
  removeRole(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.removeRole(orgId, userId, roleId, user);
  }

  @Post('organizations/:orgId/users/:userId/permissions/grant')
  @RequirePermissions('permission:grant')
  grantPermission(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: PermissionOverrideDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.grantPermission(orgId, userId, dto, user);
  }

  @Post('organizations/:orgId/users/:userId/permissions/revoke')
  @RequirePermissions('permission:revoke')
  revokePermission(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: PermissionOverrideDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.revokePermission(orgId, userId, dto, user);
  }

  @Get('roles')
  @RequirePermissions('user:read')
  roles() {
    return this.organizationsService.roles();
  }

  @Post('roles/:roleId/permissions')
  @HttpCode(200)
  @RequirePermissions('permission:grant')
  addRolePermission(
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @Body() dto: RolePermissionDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.addRolePermission(
      roleId,
      dto.permissionKey,
      user,
    );
  }

  @Delete('roles/:roleId/permissions/:permissionKey')
  @RequirePermissions('permission:revoke')
  removeRolePermission(
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @Param('permissionKey') permissionKey: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationsService.removeRolePermission(
      roleId,
      permissionKey,
      user,
    );
  }

  @Get('permissions')
  @RequirePermissions('user:read')
  permissions() {
    return this.organizationsService.permissions();
  }
}
