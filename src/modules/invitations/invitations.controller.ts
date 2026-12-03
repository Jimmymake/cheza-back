import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Public } from '@/common/decorators/public.decorator';
import { AcceptInvitationDto } from './dto/accept-invitation.dto';
import { InvitationsService } from './invitations.service';

/**
 * Used by people who do not have a password yet, so these routes are public.
 * The token in the link is the only proof of identity.
 */
@ApiTags('auth')
@Controller('auth/invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Public()
  @Post('accept')
  @HttpCode(200)
  accept(@Body() dto: AcceptInvitationDto) {
    return this.invitations.accept(dto.token, dto.password);
  }

  @Public()
  @Get(':token')
  preview(@Param('token') token: string) {
    return this.invitations.preview(token);
  }
}
