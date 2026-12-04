import { Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequirePermissions } from '@/common/decorators/require-permissions.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { InvitationsService } from './invitations.service';

/** For a person who forgot their password: an administrator emails them a link. */
@ApiTags('admin')
@ApiBearerAuth()
@Controller('admin/organizations/:orgId/users/:userId')
export class PasswordResetController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post('password-reset')
  @HttpCode(200)
  @RequirePermissions('user:update')
  send(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.invitations.sendPasswordReset(orgId, userId, user);
  }
}
