import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuditModule } from '@/modules/audit/audit.module';
import { OutboxModule } from '@/modules/outbox/outbox.module';
import { RbacModule } from '@/modules/rbac/rbac.module';

@Module({
  imports: [AuditModule, OutboxModule, RbacModule],
  controllers: [AuthController],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
