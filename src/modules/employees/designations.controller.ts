import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { DesignationsService } from './designations.service';
import {
  CreateDesignationDto,
  UpdateDesignationDto,
} from './dto/designation.dto';

@ApiTags('designations')
@ApiBearerAuth()
@Controller('designations')
export class DesignationsController {
  constructor(private readonly designationsService: DesignationsService) {}

  @Get()
  @RequirePermissions('designation:read')
  list(@CurrentUser() user: AuthUser) {
    return this.designationsService.list(user.organizationId);
  }

  @Post()
  @RequirePermissions('designation:manage')
  create(@Body() dto: CreateDesignationDto, @CurrentUser() user: AuthUser) {
    return this.designationsService.create(dto, user);
  }

  @Patch(':id')
  @RequirePermissions('designation:manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDesignationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.designationsService.update(id, dto, user);
  }

  @Delete(':id')
  @RequirePermissions('designation:manage')
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.designationsService.remove(id, user);
  }
}
