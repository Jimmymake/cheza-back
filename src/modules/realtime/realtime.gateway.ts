import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  UseFilters,
} from '@nestjs/common';
import { createAdapter } from '@socket.io/redis-adapter';
import { Server, Socket } from 'socket.io';
import { AuthService } from '@/modules/auth/auth.service';
import { AnalyticsService } from '@/modules/analytics/analytics.service';
import { WsExceptionFilter } from '@/common/filters/ws-exception.filter';
import { RedisService } from '@/redis/redis.service';
import { AuthUser } from '@/types/auth-user.interface';
import { newId } from '@/common/utils/crypto';

const AUDIT_CATEGORIES: Record<string, string[]> = {
  FINANCE: ['finance', 'salary', 'payroll'],
  TELEMARKETER: ['lead', 'call', 'campaign'],
  TELEMARKETER_LEAD: ['lead', 'call', 'campaign'],
  SUPPORT: ['ticket', 'ticket_comment'],
  TECH: ['device', 'asset', 'security', 'tech', 'auth'],
};

interface SubscribePayload {
  channel?: string;
}

@Injectable()
@UseFilters(WsExceptionFilter)
@WebSocketGateway({
  namespace: '/realtime',
  cors: { origin: true, credentials: true },
})
export class RealtimeGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnModuleInit,
    OnModuleDestroy
{
  private readonly logger = new Logger(RealtimeGateway.name);
  private readonly adapterClients: Array<{ quit: () => Promise<unknown> }> = [];

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly authService: AuthService,
    private readonly analyticsService: AnalyticsService,
    private readonly redis: RedisService,
  ) {}

  afterInit(server: Server): void {
    const rootServer = ((server as any).server ?? server) as Server;
    const pubClient = this.redis.getClient().duplicate();
    const subClient = this.redis.getClient().duplicate();
    this.adapterClients.push(pubClient, subClient);
    rootServer.adapter(createAdapter(pubClient, subClient));
    this.logger.log('Realtime adapter configured');
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(
      this.adapterClients.map((client) => client.quit().catch(() => 0)),
    );
  }

  async onModuleInit(): Promise<void> {
    await this.redis.subscribe('realtime:metric', (payload) => {
      if (!this.server || !payload?.organizationId) return;
      this.server
        .to(`org:${payload.organizationId}:dashboard:security`)
        .emit('metric.updated', payload);
    });

    await this.redis.psubscribe('realtime:audit:*', (channel, payload) => {
      void this.broadcastAudit(channel, payload);
    });
  }

  async handleConnection(socket: Socket): Promise<void> {
    try {
      const token = this.extractToken(socket);
      if (!token) throw new Error('Missing token');

      const payload = await this.authService.verifyAccessToken(token);
      const user = await this.authService.buildAuthUser(payload, newId());

      socket.data.user = user;
      socket.join(`org:${user.organizationId}:user:${user.userId}`);
      if (user.roles.includes('SUPER_ADMIN')) {
        socket.join('global:audit');
      }

      socket.emit('connected', {
        organizationId: user.organizationId,
        roles: user.roles,
      });
    } catch {
      socket.emit('auth_error', {
        code: 'UNAUTHORIZED',
        message: 'WebSocket authentication failed',
      });
      socket.disconnect(true);
    }
  }

  handleDisconnect(socket: Socket): void {
    const user = socket.data.user as AuthUser | undefined;
    if (user) {
      this.logger.debug(`Socket disconnected for user ${user.userId}`);
    }
  }

  @SubscribeMessage('subscribe')
  async subscribe(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: SubscribePayload,
  ) {
    const user = socket.data.user as AuthUser | undefined;
    if (!user) throw new WsException('UNAUTHORIZED');

    const channel = body?.channel;
    const config = this.resolveChannel(channel, user);
    if (!config) {
      throw new WsException({
        code: 'CHANNEL_NOT_ENABLED',
        message: 'Unknown or disabled channel',
      });
    }

    if (
      config.permission &&
      !user.roles.includes('SUPER_ADMIN') &&
      !user.permissions.includes(config.permission)
    ) {
      throw new WsException({
        code: 'PERMISSION_DENIED',
        message: `Missing ${config.permission}`,
      });
    }

    await socket.join(config.room);

    if (channel === 'dashboard:security') {
      const snapshot = await this.analyticsService.security(
        user.organizationId,
        user,
      );
      socket.emit('chart.snapshot', {
        organizationId: user.organizationId,
        chart: 'security-overview',
        data: snapshot.data,
      });
    }

    if (channel === 'audit:live') {
      socket.emit('chart.snapshot', {
        organizationId: user.organizationId,
        chart: 'audit-live',
        data: [],
      });
    }

    return { event: 'subscribed', data: { channel } };
  }

  @SubscribeMessage('unsubscribe')
  async unsubscribe(
    @ConnectedSocket() socket: Socket,
    @MessageBody() body: SubscribePayload,
  ) {
    const user = socket.data.user as AuthUser | undefined;
    if (!user) throw new WsException('UNAUTHORIZED');

    const channel = body?.channel;
    const config = this.resolveChannel(channel, user);
    if (config) await socket.leave(config.room);

    return { event: 'unsubscribed', data: { channel } };
  }

  private resolveChannel(
    channel: string | undefined,
    user: AuthUser,
  ): { room: string; permission?: string } | undefined {
    if (!channel) return undefined;

    if (channel === 'dashboard:security') {
      return {
        room: `org:${user.organizationId}:dashboard:security`,
        permission: 'auth:report:read',
      };
    }

    if (channel === 'audit:live') {
      return {
        room: `org:${user.organizationId}:audit:live`,
        permission: 'audit:read',
      };
    }

    if (/^user:[0-9a-f-]{36}$/.test(channel)) {
      const targetUserId = channel.slice(5);
      if (targetUserId !== user.userId && !user.permissions.includes('user:read')) {
        return undefined;
      }
      return { room: `org:${user.organizationId}:${channel}` };
    }

    return undefined;
  }

  private async broadcastAudit(channel: string, payload: Record<string, any>) {
    if (!this.server) return;

    const organizationId = channel.split(':')[2];
    if (!organizationId) return;

    const sockets = await this.server
      .in(`org:${organizationId}:audit:live`)
      .fetchSockets();

    for (const socket of sockets) {
      const user = socket.data.user as AuthUser | undefined;
      if (user && this.canSeeAuditCategory(user, payload.category)) {
        socket.emit('audit.created', payload);
      }
    }
  }

  private canSeeAuditCategory(user: AuthUser, category: string): boolean {
    if (user.roles.includes('SUPER_ADMIN')) return true;
    for (const role of user.roles) {
      if ((AUDIT_CATEGORIES[role] ?? []).includes(category)) return true;
    }
    return false;
  }

  private extractToken(socket: Socket): string | undefined {
    const authToken = socket.handshake.auth?.token;
    if (typeof authToken === 'string') return authToken;

    const queryToken = socket.handshake.query?.token;
    if (typeof queryToken === 'string') return queryToken;

    return undefined;
  }
}
