import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AuthUser } from '@/types/auth-user.interface';

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const request = ctx.switchToHttp().getRequest();
    if (!request.user) {
      throw new Error('Authenticated user is missing from request');
    }
    return request.user;
  },
);
