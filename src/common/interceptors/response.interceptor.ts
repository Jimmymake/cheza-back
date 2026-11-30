import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((data) => {
        if (context.getArgs()[1]?.statusCode === 204) {
          return data;
        }
        if (
          data &&
          typeof data === 'object' &&
          ('data' in data || 'error' in data)
        ) {
          return data;
        }
        return { data };
      }),
    );
  }
}
