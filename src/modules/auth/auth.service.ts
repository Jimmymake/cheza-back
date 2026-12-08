import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import * as jwt from 'jsonwebtoken';
import { AuditService } from '@/modules/audit/audit.service';
import { OutboxService } from '@/modules/outbox/outbox.service';
import { RbacService } from '@/modules/rbac/rbac.service';
import { PrismaService } from '@/prisma/prisma.service';
import { RedisService } from '@/redis/redis.service';
import { AuthUser, AccessTokenPayload } from '@/types/auth-user.interface';
import {
  hashToken,
  newId,
  randomOpaqueToken,
} from '@/common/utils/crypto';
import { LoginDto } from './dto/login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ResendCodeDto, VerifyLoginDto } from './dto/two-step.dto';
import { TwoStepService } from './two-step.service';

export interface RequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string;
}

const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

@Injectable()
export class AuthService {
  private readonly privateKey: string;
  private readonly publicKey: string;
  private readonly issuer: string;
  private readonly audience: string;
  private readonly accessTtl: string;
  private readonly refreshTtlDays: number;
  private readonly cookieName: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly rbac: RbacService,
    private readonly twoStep: TwoStepService,
    configService: ConfigService,
  ) {
    const privateKey = configService.get<string>('jwt.privateKey');
    const publicKey = configService.get<string>('jwt.publicKey');
    if (!privateKey || !publicKey) {
      throw new Error('JWT signing keys are not configured');
    }
    this.privateKey = privateKey;
    this.publicKey = publicKey;
    this.issuer = configService.get<string>('jwt.issuer') ?? 'cheza-back';
    this.audience = configService.get<string>('jwt.audience') ?? 'cheza-clients';
    this.accessTtl = configService.get<string>('jwt.ttl') ?? '15m';
    this.refreshTtlDays = configService.get<number>('refresh.ttlDays') ?? 14;
    this.cookieName =
      configService.get<string>('refresh.cookieName') ?? 'refresh_token';
  }

  get refreshCookieName(): string {
    return this.cookieName;
  }

  private signAccessToken(input: {
    userId: string;
    sessionId: string;
    organizationId: string;
    roles: string[];
    permissionVer: number;
  }): string {
    return jwt.sign(
      {
        sub: input.userId,
        sid: input.sessionId,
        orgId: input.organizationId,
        roles: input.roles,
        permVer: input.permissionVer,
        jti: newId(),
      },
      this.privateKey,
      {
        algorithm: 'RS256',
        expiresIn: this.accessTtl as jwt.SignOptions['expiresIn'],
        issuer: this.issuer,
        audience: this.audience,
      },
    );
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    const payload = jwt.verify(token, this.publicKey, {
      algorithms: ['RS256'],
      issuer: this.issuer,
      audience: this.audience,
    }) as AccessTokenPayload;

    const denied = await this.redis.get(`auth:denied:jti:${payload.jti}`);
    if (denied) {
      throw new UnauthorizedException({
        code: 'TOKEN_REVOKED',
        message: 'Access token has been revoked',
      });
    }

    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      select: { status: true, organizationId: true, permissionVer: true },
    });

    if (
      !session ||
      session.status !== 'ACTIVE' ||
      session.organizationId !== payload.orgId
    ) {
      throw new UnauthorizedException({
        code: 'SESSION_INVALID',
        message: 'Session is no longer active',
      });
    }

    if (session.permissionVer !== payload.permVer) {
      throw new UnauthorizedException({
        code: 'PERMISSIONS_CHANGED',
        message: 'Permissions changed; please refresh your access token',
      });
    }

    return payload;
  }

  async buildAuthUser(
    payload: AccessTokenPayload,
    requestId: string,
  ): Promise<AuthUser> {
    await this.rbac.ensureMembership(payload.sub, payload.orgId);
    const permissions = await this.rbac.getEffectivePermissions(
      payload.sub,
      payload.orgId,
    );

    return {
      userId: payload.sub,
      sessionId: payload.sid,
      organizationId: payload.orgId,
      roles: payload.roles,
      permissions,
      requestId,
      tokenJti: payload.jti,
      tokenExp: payload.exp,
    };
  }

  async login(dto: LoginDto, context: RequestContext) {
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: dto.email, mode: 'insensitive' } },
    });

    const now = new Date();

    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    if (user.lockedUntil && user.lockedUntil > now) {
      throw new UnauthorizedException({
        code: 'ACCOUNT_LOCKED',
        message: 'Account is temporarily locked',
      });
    }

    let passwordValid = false;
    try {
      passwordValid = await argon2.verify(user.passwordHash, dto.password);
    } catch {
      passwordValid = false;
    }

    if (!passwordValid) {
      const attempts = user.failedLoginAttempts + 1;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: attempts,
          lockedUntil:
            attempts >= MAX_LOGIN_ATTEMPTS
              ? new Date(now.getTime() + LOCK_MINUTES * 60_000)
              : null,
        },
      });
      const membership = await this.prisma.organizationUser.findFirst({
        where: { userId: user.id, status: 'ACTIVE' },
        select: { organizationId: true },
      });
      await this.audit.log({
        organizationId: membership?.organizationId ?? null,
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.login_failed',
        category: 'auth',
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
        correlationId: context.requestId,
        metadata: { reason: 'invalid_password' },
      });
      await this.outbox.enqueue({
        organizationId: membership?.organizationId ?? null,
        topic: 'auth.events',
        eventType: 'auth.login_failed',
        eventKey: newId(),
        actorId: user.id,
        correlationId: context.requestId,
        payload: { email: user.email, reason: 'invalid_password' },
      });
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    const { organizationId, roles } = await this.defaultMembership(user.id);

    if (await this.twoStep.required(user.id, organizationId, roles)) {
      // The password was right, but the sign-in is not finished: no session
      // and no tokens until the emailed code comes back.
      const twoStep = await this.twoStep.start({
        userId: user.id,
        organizationId,
        email: user.email,
        firstName: user.firstName,
      });
      await this.audit.log({
        organizationId,
        actorId: user.id,
        actorEmail: user.email,
        action: 'auth.two_step_sent',
        category: 'auth',
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
        correlationId: context.requestId,
      });
      return { twoStep };
    }

    return this.openSession(user, organizationId, roles, context, 'password');
  }

  /** The second step: the six-digit code from the email finishes the sign-in. */
  async verifyLogin(dto: VerifyLoginDto, context: RequestContext) {
    const outcome = await this.twoStep.verify(dto.challengeId, dto.code);
    if (!outcome.ok) {
      if (outcome.userId) {
        await this.audit.log({
          organizationId: outcome.organizationId ?? null,
          actorId: outcome.userId,
          action: 'auth.login_failed',
          category: 'auth',
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
          correlationId: context.requestId,
          metadata: { reason: `two_step_${outcome.reason}` },
        });
      }
      if (outcome.reason === 'wrong_code') {
        throw new UnauthorizedException({
          code: 'TWO_STEP_CODE_INVALID',
          message: 'That code is not right. Check the email and try again.',
        });
      }
      throw this.twoStep.expired();
    }

    const user = await this.prisma.user.findUnique({
      where: { id: outcome.userId },
    });
    if (
      !user ||
      user.status !== 'ACTIVE' ||
      (user.lockedUntil && user.lockedUntil > new Date())
    ) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }
    // Looked up again: the account may have changed while the code was out.
    const { organizationId, roles } = await this.defaultMembership(user.id);
    return this.openSession(
      user,
      organizationId,
      roles,
      context,
      'password_email_code',
    );
  }

  resendLoginCode(dto: ResendCodeDto) {
    return this.twoStep.resend(dto.challengeId);
  }

  /** The organization a person lands in when they sign in, and their roles there. */
  private async defaultMembership(userId: string) {
    const memberships = await this.prisma.organizationUser.findMany({
      where: {
        userId,
        status: 'ACTIVE',
        organization: { status: 'ACTIVE' },
      },
      select: { organizationId: true, isDefault: true },
    });

    if (memberships.length === 0) {
      throw new ForbiddenException({
        code: 'NO_ACTIVE_ORGANIZATION',
        message: 'User has no active organization membership',
      });
    }

    const membership =
      memberships.find((item) => item.isDefault) ?? memberships[0];
    const organizationId = membership.organizationId;
    const roles = await this.rbac.getRoleNames(userId, organizationId);
    return { organizationId, roles };
  }

  /** Creates the session and tokens once every sign-in step has passed. */
  private async openSession(
    user: { id: string; email: string },
    organizationId: string,
    roles: string[],
    context: RequestContext,
    method: 'password' | 'password_email_code',
  ) {
    const now = new Date();
    const refreshToken = randomOpaqueToken();
    const tokenHash = hashToken(refreshToken);
    const expiresAt = new Date(
      now.getTime() + this.refreshTtlDays * 24 * 60 * 60 * 1000,
    );

    const session = await this.prisma.$transaction(async (tx) => {
      const created = await tx.session.create({
        data: {
          userId: user.id,
          organizationId,
          status: 'ACTIVE',
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
          permissionVer: 1,
        },
      });

      await tx.refreshToken.create({
        data: {
          sessionId: created.id,
          userId: user.id,
          organizationId,
          familyId: newId(),
          tokenHash,
          expiresAt,
        },
      });

      await tx.user.update({
        where: { id: user.id },
        data: {
          lastLoginAt: now,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });

      await this.audit.log(
        {
          organizationId,
          actorId: user.id,
          actorEmail: user.email,
          actorRole: roles[0] ?? null,
          action: 'auth.login_success',
          category: 'auth',
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
          correlationId: context.requestId,
          metadata: { method },
        },
        tx,
      );

      await this.outbox.enqueue(
        {
          organizationId,
          topic: 'auth.events',
          eventType: 'auth.login_success',
          eventKey: newId(),
          actorId: user.id,
          correlationId: context.requestId,
          payload: { method, sessionId: created.id },
        },
        tx,
      );

      return created;
    });

    const accessToken = this.signAccessToken({
      userId: user.id,
      sessionId: session.id,
      organizationId,
      roles,
      permissionVer: session.permissionVer,
    });
    const permissions = await this.rbac.getEffectivePermissions(
      user.id,
      organizationId,
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: this.accessTtl,
      user: {
        id: user.id,
        email: user.email,
        organizationId,
        roles,
        permissions,
      },
    };
  }

  async refresh(refreshToken: string, context: RequestContext) {
    const tokenHash = hashToken(refreshToken);
    const record = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: { session: true, user: true },
    });

    if (!record) {
      throw new UnauthorizedException({
        code: 'INVALID_REFRESH_TOKEN',
        message: 'Refresh token is invalid',
      });
    }

    if (record.revokedAt) {
      await this.prisma.$transaction(async (tx) => {
        await tx.refreshToken.updateMany({
          where: { familyId: record.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await tx.session.updateMany({
          where: { id: record.sessionId, status: 'ACTIVE' },
          data: { status: 'REVOKED', revokedAt: new Date() },
        });
        await this.audit.log(
          {
            organizationId: record.organizationId,
            actorId: record.userId,
            actorEmail: record.user.email,
            action: 'auth.refresh_reuse_detected',
            category: 'auth',
            ipAddress: context.ipAddress ?? null,
            userAgent: context.userAgent ?? null,
            correlationId: context.requestId,
            metadata: { familyId: record.familyId },
          },
          tx,
        );
        await this.outbox.enqueue(
          {
            organizationId: record.organizationId,
            topic: 'auth.events',
            eventType: 'auth.refresh_reuse_detected',
            eventKey: newId(),
            actorId: record.userId,
            correlationId: context.requestId,
            payload: { familyId: record.familyId },
          },
          tx,
        );
      });
      throw new UnauthorizedException({
        code: 'REFRESH_REUSE_DETECTED',
        message: 'Refresh token reuse detected',
      });
    }

    if (record.expiresAt <= new Date()) {
      throw new UnauthorizedException({
        code: 'REFRESH_TOKEN_EXPIRED',
        message: 'Refresh token has expired',
      });
    }

    if (
      record.session.status !== 'ACTIVE' ||
      record.user.status !== 'ACTIVE'
    ) {
      throw new UnauthorizedException({
        code: 'SESSION_INVALID',
        message: 'Session is no longer active',
      });
    }

    await this.rbac.ensureMembership(record.userId, record.organizationId);

    const newRefreshToken = randomOpaqueToken();
    const newTokenId = newId();
    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.refreshToken.update({
        where: { id: record.id },
        data: { revokedAt: now, replacedBy: newTokenId },
      });

      const created = await tx.refreshToken.create({
        data: {
          id: newTokenId,
          sessionId: record.sessionId,
          userId: record.userId,
          organizationId: record.organizationId,
          familyId: record.familyId,
          tokenHash: hashToken(newRefreshToken),
          expiresAt: new Date(
            now.getTime() + this.refreshTtlDays * 24 * 60 * 60 * 1000,
          ),
        },
      });

      await tx.session.update({
        where: { id: record.sessionId },
        data: { lastUsedAt: now },
      });

      await this.audit.log(
        {
          organizationId: record.organizationId,
          actorId: record.userId,
          actorEmail: record.user.email,
          action: 'auth.refreshed',
          category: 'auth',
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
          correlationId: context.requestId,
        },
        tx,
      );

      return created;
    });

    const roles = await this.rbac.getRoleNames(
      record.userId,
      updated.organizationId,
    );
    const currentSession = await this.prisma.session.findUnique({
      where: { id: record.sessionId },
      select: { permissionVer: true },
    });
    const accessToken = this.signAccessToken({
      userId: record.userId,
      sessionId: record.sessionId,
      organizationId: updated.organizationId,
      roles,
      permissionVer: currentSession?.permissionVer ?? record.session.permissionVer,
    });

    return {
      accessToken,
      refreshToken: newRefreshToken,
      expiresIn: this.accessTtl,
    };
  }

  async logout(user: AuthUser, context: RequestContext): Promise<void> {
    const ttl = user.tokenExp
      ? Math.max(1, user.tokenExp - Math.floor(Date.now() / 1000))
      : 900;

    if (user.tokenJti) {
      await this.redis.set(
        `auth:denied:jti:${user.tokenJti}`,
        '1',
        ttl,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.session.updateMany({
        where: { id: user.sessionId, status: 'ACTIVE' },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await tx.refreshToken.updateMany({
        where: { sessionId: user.sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'auth.logout',
          category: 'auth',
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
          correlationId: context.requestId,
        },
        tx,
      );
    });
  }

  async logoutAll(user: AuthUser, context: RequestContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.session.updateMany({
        where: {
          userId: user.userId,
          organizationId: user.organizationId,
          status: 'ACTIVE',
        },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await tx.refreshToken.updateMany({
        where: {
          userId: user.userId,
          organizationId: user.organizationId,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          action: 'auth.logout_all',
          category: 'auth',
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
          correlationId: context.requestId,
        },
        tx,
      );
    });
  }

  async changePassword(
    user: AuthUser,
    dto: ChangePasswordDto,
    context: RequestContext,
  ): Promise<void> {
    const account = await this.prisma.user.findUnique({
      where: { id: user.userId },
    });

    if (!account) {
      throw new UnauthorizedException({
        code: 'USER_NOT_FOUND',
        message: 'User no longer exists',
      });
    }

    let valid = false;
    try {
      valid = await argon2.verify(account.passwordHash, dto.currentPassword);
    } catch {
      valid = false;
    }

    if (!valid) {
      throw new ForbiddenException({
        code: 'CURRENT_PASSWORD_INVALID',
        message: 'Current password is incorrect',
      });
    }

    const passwordHash = await argon2.hash(dto.newPassword);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.userId },
        data: { passwordHash, mustChangePassword: false },
      });
      await tx.session.updateMany({
        where: {
          userId: user.userId,
          id: { not: user.sessionId },
          status: 'ACTIVE',
        },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await this.audit.log(
        {
          organizationId: user.organizationId,
          actorId: user.userId,
          actorEmail: account.email,
          action: 'auth.password_changed',
          category: 'auth',
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
          correlationId: context.requestId,
        },
        tx,
      );
    });
  }

  async switchOrganization(
    user: AuthUser,
    targetOrganizationId: string,
    context: RequestContext,
  ) {
    if (targetOrganizationId === user.organizationId) {
      return { accessToken: undefined, organizationId: user.organizationId };
    }

    await this.rbac.ensureMembership(user.userId, targetOrganizationId);

    await this.prisma.session.update({
      where: { id: user.sessionId },
      data: { organizationId: targetOrganizationId },
    });
    await this.prisma.refreshToken.updateMany({
      where: { sessionId: user.sessionId },
      data: { organizationId: targetOrganizationId },
    });
    await this.redis.del(
      `auth:user:perms:${user.userId}:${user.organizationId}`,
    );
    await this.rbac.invalidate(user.userId, targetOrganizationId);

    const session = await this.prisma.session.findUnique({
      where: { id: user.sessionId },
    });
    if (!session) {
      throw new UnauthorizedException({
        code: 'SESSION_INVALID',
        message: 'Session no longer exists',
      });
    }

    const roles = await this.rbac.getRoleNames(
      user.userId,
      targetOrganizationId,
    );

    await this.audit.log({
      organizationId: targetOrganizationId,
      actorId: user.userId,
      action: 'auth.organization_switched',
      category: 'auth',
      ipAddress: context.ipAddress ?? null,
      userAgent: context.userAgent ?? null,
      correlationId: context.requestId,
      metadata: { from: user.organizationId, to: targetOrganizationId },
    });

    return {
      accessToken: this.signAccessToken({
        userId: user.userId,
        sessionId: user.sessionId,
        organizationId: targetOrganizationId,
        roles,
        permissionVer: session.permissionVer,
      }),
      organizationId: targetOrganizationId,
      roles,
    };
  }

  async me(user: AuthUser) {
    const account = await this.prisma.user.findUnique({
      where: { id: user.userId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        status: true,
        lastLoginAt: true,
      },
    });

    const organization = await this.prisma.organization.findUnique({
      where: { id: user.organizationId },
      select: { id: true, name: true, slug: true, status: true },
    });

    return {
      user: account,
      organization,
      roles: user.roles,
      permissions: user.permissions,
    };
  }

  async organizations(userId: string) {
    const memberships = await this.prisma.organizationUser.findMany({
      where: { userId, status: 'ACTIVE' },
      include: { organization: { select: { id: true, name: true, slug: true } } },
    });

    return Promise.all(
      memberships.map(async (membership) => ({
        id: membership.organization.id,
        name: membership.organization.name,
        slug: membership.organization.slug,
        isDefault: membership.isDefault,
        roles: await this.rbac.getRoleNames(userId, membership.organizationId),
      })),
    );
  }
}
