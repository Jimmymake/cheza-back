import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';
import { AuditModule } from '@/modules/audit/audit.module';
import { RbacModule } from '@/modules/rbac/rbac.module';

@Module({
  imports: [AuditModule, RbacModule],
  controllers: [OrganizationsController, AdminController],
  providers: [OrganizationsService],
  exports: [OrganizationsService],
})
export class OrganizationsModule {}
