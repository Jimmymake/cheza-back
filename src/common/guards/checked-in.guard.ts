import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { ALLOW_BEFORE_CHECK_IN_KEY } from '@/common/decorators/allow-before-check-in.decorator';
import { PUBLIC_KEY } from '@/common/decorators/public.decorator';
import {
  OPEN_FOR_MS,
  worksOnlyCheckedIn,
} from '@/modules/attendance/attendance-rules';
import { PrismaService } from '@/prisma/prisma.service';

const READING = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * A telemarketer may look at everything they normally see, but changes
 * nothing until they have checked in, and nothing again once they have
 * checked out. Everyone else is not affected.
 */
@Injectable()
export class CheckedInGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (READING.has(request.method)) return true;

    const targets = [context.getHandler(), context.getClass()];
    if (
      this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets) ||
      this.reflector.getAllAndOverride<boolean>(
        ALLOW_BEFORE_CHECK_IN_KEY,
        targets,
      )
    ) {
      return true;
    }

    const user = request.user;
    if (!user || !worksOnlyCheckedIn(user.roles)) return true;

    const employee = await this.prisma.employee.findFirst({
      where: {
        organizationId: user.organizationId,
        userId: user.userId,
        deletedAt: null,
      },
      select: { id: true },
    });
    // With no employee record there is nothing to check in to.
    if (!employee) return true;

    const now = new Date();
    const open = await this.prisma.attendance.findFirst({
      where: {
        employeeId: employee.id,
        checkOutAt: null,
        checkInAt: { gte: new Date(now.getTime() - OPEN_FOR_MS), lte: now },
      },
      select: { id: true },
    });
    if (open) return true;

    throw new ForbiddenException({
      code: 'ATTENDANCE_CHECK_IN_REQUIRED',
      message: 'Check in first. Until then you can only view.',
    });
  }
}
