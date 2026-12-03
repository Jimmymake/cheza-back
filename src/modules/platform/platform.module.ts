import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/audit.module';
import { PlatformService } from './platform.service';
import { PlayersController } from './players.controller';

@Module({
  imports: [AuditModule],
  controllers: [PlayersController],
  providers: [PlatformService],
  exports: [PlatformService],
})
export class PlatformModule {}
