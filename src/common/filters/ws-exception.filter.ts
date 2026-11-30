import { ArgumentsHost, Catch, Logger } from '@nestjs/common';
import { BaseWsExceptionFilter, WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';

@Catch(WsException)
export class WsExceptionFilter extends BaseWsExceptionFilter {
  private readonly logger = new Logger(WsExceptionFilter.name);

  catch(exception: WsException, host: ArgumentsHost): void {
    const ws = host.switchToWs();
    const client = ws.getClient<Socket>();
    const data = ws.getData<{ channel?: string }>();
    const error = exception.getError();

    const payload =
      error && typeof error === 'object'
        ? (error as Record<string, unknown>)
        : { message: String(error) };

    const code =
      typeof payload.code === 'string'
        ? payload.code
        : 'SUBSCRIPTION_ERROR';
    const message =
      typeof payload.message === 'string'
        ? payload.message
        : 'WebSocket request failed';

    if (code === 'SUBSCRIPTION_ERROR') {
      this.logger.warn(message);
    }

    client.emit('subscription_error', {
      status: 'error',
      channel: data?.channel,
      code,
      message,
    });
  }
}
