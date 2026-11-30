import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { newId } from '@/common/utils/crypto';

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    const header = request.headers['x-request-id'];
    const requestId =
      typeof header === 'string' && header.length > 0 ? header : newId();

    request.requestId = requestId;
    response.setHeader('X-Request-Id', requestId);
    next();
  }
}
