import {
  Body,
  Controller,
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
import {
  AssignTicketDto,
  CommentDto,
  CreateTicketDto,
  TicketQueryDto,
  UpdateTicketDto,
} from './dto/ticket.dto';
import { TicketsService } from './tickets.service';

/**
 * Problems reported by ChezaScore players. Support and telemarketers raise
 * them; Support works them. Without `ticket:read:all` a person sees only the
 * tickets they raised or were given.
 */
@ApiTags('tickets')
@ApiBearerAuth()
@Controller('tickets')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Get()
  @RequirePermissions('ticket:read')
  findAll(@Query() query: TicketQueryDto, @CurrentUser() user: AuthUser) {
    return this.tickets.findAll(query, user);
  }

  @Get('summary')
  @RequirePermissions('ticket:read')
  summary(@CurrentUser() user: AuthUser) {
    return this.tickets.summary(user);
  }

  /** People a ticket can be assigned to. */
  @Get('agents')
  @RequirePermissions('ticket:assign')
  agents(@CurrentUser() user: AuthUser) {
    return this.tickets.agents(user);
  }

  @Post()
  @RequirePermissions('ticket:create')
  create(@Body() dto: CreateTicketDto, @CurrentUser() user: AuthUser) {
    return this.tickets.create(dto, user);
  }

  @Get(':id')
  @RequirePermissions('ticket:read')
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.tickets.findOne(id, user);
  }

  @Patch(':id')
  @RequirePermissions('ticket:update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTicketDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tickets.update(id, dto, user);
  }

  @Post(':id/assign')
  @HttpCode(200)
  @RequirePermissions('ticket:assign')
  assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignTicketDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tickets.assign(id, dto.userId, user);
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermissions('ticket:close')
  close(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.tickets.close(id, user);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermissions('ticket:close')
  reopen(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.tickets.reopen(id, user);
  }

  @Post(':id/comments')
  @RequirePermissions('ticket_comment:create')
  comment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CommentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.tickets.comment(id, dto.body, user);
  }
}
