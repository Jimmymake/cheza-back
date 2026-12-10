import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import configuration from '@/config/configuration';
import { envValidationSchema } from '@/config/env.validation';
import { AllExceptionsFilter } from '@/common/filters/all-exceptions.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { CheckedInGuard } from '@/common/guards/checked-in.guard';
import { RequestIdMiddleware } from '@/common/middleware/request-id.middleware';
import { ResponseInterceptor } from '@/common/interceptors/response.interceptor';
import { PrismaModule } from '@/prisma/prisma.module';
import { RedisModule } from '@/redis/redis.module';
import { AnalyticsModule } from '@/modules/analytics/analytics.module';
import { AuditModule } from '@/modules/audit/audit.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { EmployeesModule } from '@/modules/employees/employees.module';
import { InvitationsModule } from './modules/invitations/invitations.module';
import { FinanceModule } from '@/modules/finance/finance.module';
import { HealthModule } from '@/modules/health/health.module';
import { AttendanceModule } from '@/modules/attendance/attendance.module';
import { LeadsModule } from '@/modules/leads/leads.module';
import { TicketsModule } from '@/modules/tickets/tickets.module';
import { MailModule } from '@/modules/mail/mail.module';
import { OrganizationsModule } from '@/modules/organizations/organizations.module';
import { OutboxModule } from '@/modules/outbox/outbox.module';
import { PlatformModule } from '@/modules/platform/platform.module';
import { RealtimeModule } from '@/modules/realtime/realtime.module';
import { RbacModule } from '@/modules/rbac/rbac.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema: envValidationSchema,
    }),
    PrismaModule,
    RedisModule,
    RbacModule,
    AuditModule,
    AuthModule,
    OrganizationsModule,
    EmployeesModule,
    OutboxModule,
    AnalyticsModule,
    RealtimeModule,
    HealthModule,
    MailModule,
    FinanceModule,
    InvitationsModule,
    PlatformModule,
    LeadsModule,
    TicketsModule,
    AttendanceModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_GUARD, useClass: CheckedInGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('*');
  }
}
