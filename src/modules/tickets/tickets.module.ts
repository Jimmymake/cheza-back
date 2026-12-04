import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { TicketsController } from './tickets.controller';
import { TicketsService } from './tickets.service';

/** Player problems raised by staff and worked by Support. */
@Module({
  imports: [AuditModule],
  controllers: [TicketsController],
  providers: [TicketsService],
})
export class TicketsModule {}
