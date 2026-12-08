import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InvitationPurpose, Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { hashToken, randomOpaqueToken } from '@/common/utils/crypto';
import { AuditService } from '@/modules/audit/audit.service';
import { MailService } from '@/modules/mail/mail.service';
import { PrismaService } from '@/prisma/prisma.service';
import { AuthUser } from '@/types/auth-user.interface';

/** What an employee needs for their login to be set up. */
export interface InviteEmployeeInput {
  organizationId: string;
  employeeId: string;
  email: string;
  firstName: string;
  lastName: string;
  /** Role the login starts with, or null for none. */
  roleName: string | null;
  invitedBy: AuthUser;
}

/** An invitation that still has to be emailed. The token is never stored. */
export interface PendingInvitation {
  email: string;
  firstName: string;
  organizationName: string;
  token: string;
  expiresAt: Date;
}

/** How long a password reset link works. It is short: the link is a key. */
const RESET_TTL_MINUTES = 60;

export type InvitationOutcome =
  /** The email was handed to the mail provider. */
  | 'sent'
  /** The account is ready but the email could not be sent; resend it. */
  | 'failed'
  /** The email belongs to someone who already has a working login. */
  | 'existing_user'
  /** The employee has no email, so no login was created. */
  | 'none';

@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);
  private readonly frontendUrl: string;
  private readonly ttlHours: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    configService: ConfigService,
  ) {
    this.frontendUrl = (
      configService.get<string>('app.frontendUrl') ?? 'http://localhost:3001'
    ).replace(/\/+$/, '');
    this.ttlHours = configService.get<number>('app.inviteTtlHours') ?? 72;
  }

  /**
   * Gives an employee a login, inside the transaction that creates them.
   * A new email gets an account that cannot log in yet, plus an invitation to
   * email. An email that already has a working login is simply linked.
   * Returns the invitation to send, or null when none is needed.
   */
  async prepareForEmployee(
    tx: Prisma.TransactionClient,
    input: InviteEmployeeInput,
  ): Promise<PendingInvitation | null> {
    const { organizationId, invitedBy } = input;
    const email = input.email.trim().toLowerCase();

    let user = await tx.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    const isNew = !user;

    if (!user) {
      user = await tx.user.create({
        data: {
          email,
          firstName: input.firstName,
          lastName: input.lastName,
          status: 'INVITED',
          // Nobody knows this value, so it cannot be used to log in.
          passwordHash: await argon2.hash(randomOpaqueToken()),
        },
      });
    }

    // A deleted employee no longer holds its login, so the email is free to
    // be used again. Deleting releases the link; this covers older rows.
    await tx.employee.updateMany({
      where: { organizationId, userId: user.id, deletedAt: { not: null } },
      data: { userId: null },
    });

    const linked = await tx.employee.findFirst({
      where: { organizationId, userId: user.id, id: { not: input.employeeId } },
      select: { id: true },
    });
    if (linked) {
      throw new ConflictException({
        code: 'EMAIL_IN_USE',
        message: 'This email already belongs to another employee',
      });
    }

    const pending = user.status === 'INVITED';
    await tx.organizationUser.upsert({
      where: { organizationId_userId: { organizationId, userId: user.id } },
      update: {},
      create: {
        organizationId,
        userId: user.id,
        status: pending ? 'INVITED' : 'ACTIVE',
        isDefault: isNew,
        invitedBy: invitedBy.userId,
      },
    });

    if (input.roleName) {
      const role = await tx.role.findUnique({
        where: { name: input.roleName },
        select: { id: true },
      });
      const held = role
        ? await tx.userRole.findFirst({
            where: { organizationId, userId: user.id, roleId: role.id },
            select: { id: true },
          })
        : null;
      if (role && !held) {
        await tx.userRole.create({
          data: {
            organizationId,
            userId: user.id,
            roleId: role.id,
            assignedBy: invitedBy.userId,
          },
        });
      }
    }

    await tx.employee.update({
      where: { id: input.employeeId },
      data: { userId: user.id },
    });

    if (!pending) return null;

    const invitation = await this.issue(tx, organizationId, user, invitedBy);
    await this.audit.log(
      {
        organizationId,
        actorId: invitedBy.userId,
        action: 'user.invited',
        category: 'user',
        targetType: 'user',
        targetId: user.id,
        correlationId: invitedBy.requestId,
        metadata: { employeeId: input.employeeId, role: input.roleName },
      },
      tx,
    );
    return invitation;
  }

  /** Sends a fresh invitation to an employee who has not set a password yet. */
  async resend(employeeId: string, actor: AuthUser): Promise<InvitationOutcome> {
    const organizationId = actor.organizationId;
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, organizationId, deletedAt: null },
      include: { user: true },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    if (!employee.user || employee.user.status !== 'INVITED') {
      throw new BadRequestException({
        code: 'NOT_PENDING',
        message: 'This employee has no pending invitation',
      });
    }

    const user = employee.user;
    const invitation = await this.prisma.$transaction(async (tx) => {
      const issued = await this.issue(tx, organizationId, user, actor);
      await this.audit.log(
        {
          organizationId,
          actorId: actor.userId,
          action: 'user.invitation_resent',
          category: 'user',
          targetType: 'user',
          targetId: user.id,
          correlationId: actor.requestId,
          metadata: { employeeId },
        },
        tx,
      );
      return issued;
    });

    return this.deliver(invitation);
  }

  /**
   * Emails an invitation. Never throws: the employee already exists, so a
   * mail failure is reported as 'failed' and the invitation can be resent.
   */
  async deliver(invitation: PendingInvitation | null): Promise<InvitationOutcome> {
    if (!invitation) return 'existing_user';

    const link = `${this.frontendUrl}/accept-invite?token=${encodeURIComponent(
      invitation.token,
    )}`;
    const hours = this.ttlHours;
    const validFor =
      hours % 24 === 0 ? `${hours / 24} day(s)` : `${hours} hour(s)`;

    try {
      await this.mail.send({
        to: invitation.email,
        subject: `You have been invited to ${invitation.organizationName}`,
        heading: `Welcome to ${invitation.organizationName}`,
        action: { label: 'Create my password', url: link },
        body: [
          `Hello ${invitation.firstName},`,
          '',
          `An account has been created for you at ${invitation.organizationName}.`,
          'Use the button below to create your password:',
          '',
          link,
          '',
          `The link works once and is valid for ${validFor}.`,
          'If you were not expecting this email, you can ignore it.',
        ].join('\n'),
      });
      return 'sent';
    } catch {
      // The link is a credential, so it is never written to the log.
      this.logger.warn('Invitation email could not be sent');
      return 'failed';
    }
  }

  /** What the "create your password" page shows before the form. */
  async preview(token: string) {
    const invitation = await this.findUsable(token);
    return {
      email: invitation.user.email,
      firstName: invitation.user.firstName,
      organizationName: invitation.organization.name,
      expiresAt: invitation.expiresAt,
      purpose: invitation.purpose,
    };
  }

  /**
   * Sets the password. For an invitation this turns the invited account into
   * a working login; for a reset link it replaces the forgotten password and
   * signs the person out everywhere.
   */
  async accept(token: string, password: string) {
    const invitation = await this.findUsable(token);
    const passwordHash = await argon2.hash(password);
    const { userId, organizationId } = invitation;
    const isReset = invitation.purpose === InvitationPurpose.PASSWORD_RESET;

    await this.prisma.$transaction(async (tx) => {
      // Guards against the same link being submitted twice at once.
      const claimed = await tx.userInvitation.updateMany({
        where: { id: invitation.id, acceptedAt: null },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count === 0) throw invalid();

      await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          // A reset never changes whether the account is allowed to sign in.
          ...(isReset ? {} : { status: 'ACTIVE' }),
          mustChangePassword: false,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });
      if (isReset) {
        // Whoever knew the old password is signed out on every device.
        await tx.session.updateMany({
          where: { userId, status: 'ACTIVE' },
          data: { status: 'REVOKED', revokedAt: new Date() },
        });
        await tx.refreshToken.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      } else {
        await tx.organizationUser.updateMany({
          where: { userId, status: 'INVITED' },
          data: { status: 'ACTIVE' },
        });
      }
      // Any other outstanding links for this person stop working.
      await tx.userInvitation.deleteMany({
        where: { userId, acceptedAt: null },
      });
      await this.audit.log(
        {
          organizationId,
          actorId: userId,
          action: isReset ? 'user.password_reset' : 'user.invitation_accepted',
          category: 'user',
          targetType: 'user',
          targetId: userId,
        },
        tx,
      );
    });

    return {
      message: isReset
        ? 'Password changed. You can now sign in.'
        : 'Password created. You can now sign in.',
    };
  }

  /**
   * Emails a person a link to choose a new password, for when they forgot
   * theirs. Their current password keeps working until they use the link.
   */
  async sendPasswordReset(
    organizationId: string,
    userId: string,
    actor: AuthUser,
  ): Promise<{ outcome: 'sent' | 'failed'; sentTo: string; expiresInMinutes: number }> {
    if (
      !actor.roles.includes('SUPER_ADMIN') &&
      actor.organizationId !== organizationId
    ) {
      throw new ForbiddenException({
        code: 'ORGANIZATION_ACCESS_DENIED',
        message: 'Cannot manage a different organization',
      });
    }

    const membership = await this.prisma.organizationUser.findFirst({
      where: { organizationId, userId },
      include: {
        user: {
          select: { id: true, email: true, firstName: true, status: true },
        },
      },
    });
    if (!membership) throw new NotFoundException('User not found');
    const user = membership.user;
    if (user.status === 'INVITED') {
      throw new BadRequestException({
        code: 'NO_PASSWORD_YET',
        message:
          'This person has not created a password yet. Resend their invitation instead.',
      });
    }
    if (user.status !== 'ACTIVE') {
      throw new BadRequestException({
        code: 'USER_NOT_ACTIVE',
        message: 'This account is not active, so its password cannot be reset.',
      });
    }

    const link = await this.prisma.$transaction(async (tx) => {
      const issued = await this.issue(
        tx,
        organizationId,
        user,
        actor,
        InvitationPurpose.PASSWORD_RESET,
      );
      await this.audit.log(
        {
          organizationId,
          actorId: actor.userId,
          action: 'user.password_reset_sent',
          category: 'user',
          targetType: 'user',
          targetId: user.id,
          correlationId: actor.requestId,
        },
        tx,
      );
      return issued;
    });

    const url = `${this.frontendUrl}/reset-password?token=${encodeURIComponent(
      link.token,
    )}`;
    let outcome: 'sent' | 'failed' = 'sent';
    try {
      await this.mail.send({
        to: link.email,
        subject: `Reset your ${link.organizationName} password`,
        heading: 'Choose a new password',
        action: { label: 'Choose a new password', url },
        body: [
          `Hello ${link.firstName},`,
          '',
          `An administrator at ${link.organizationName} sent you this link to choose a new password:`,
          '',
          url,
          '',
          `The link works once and is valid for ${RESET_TTL_MINUTES} minutes.`,
          'Your current password keeps working until you use it.',
          'If you did not ask for this, you can ignore this email.',
        ].join('\n'),
      });
    } catch {
      // The link is a credential, so it is never written to the log.
      this.logger.warn('Password reset email could not be sent');
      outcome = 'failed';
    }

    return {
      outcome,
      sentTo: maskEmail(link.email),
      expiresInMinutes: RESET_TTL_MINUTES,
    };
  }

  /** Creates the invitation row; earlier unused links for the user are removed. */
  private async issue(
    tx: Prisma.TransactionClient,
    organizationId: string,
    user: { id: string; email: string; firstName: string },
    invitedBy: AuthUser,
    purpose: InvitationPurpose = InvitationPurpose.INVITE,
  ): Promise<PendingInvitation> {
    const token = randomOpaqueToken();
    const lifetimeMs =
      purpose === InvitationPurpose.PASSWORD_RESET
        ? RESET_TTL_MINUTES * 60_000
        : this.ttlHours * 3_600_000;
    const expiresAt = new Date(Date.now() + lifetimeMs);

    await tx.userInvitation.deleteMany({
      where: { userId: user.id, acceptedAt: null },
    });
    await tx.userInvitation.create({
      data: {
        organizationId,
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt,
        invitedById: invitedBy.userId,
        purpose,
      },
    });
    const organization = await tx.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true },
    });

    return {
      email: user.email,
      firstName: user.firstName,
      organizationName: organization.name,
      token,
      expiresAt,
    };
  }

  private async findUsable(token: string) {
    const invitation = await this.prisma.userInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        user: { select: { email: true, firstName: true, status: true } },
        organization: { select: { name: true } },
      },
    });
    // An invitation is for someone who has no password yet; a reset link is
    // for a working login. A suspended or disabled account can use neither.
    const expectedStatus =
      invitation?.purpose === InvitationPurpose.PASSWORD_RESET
        ? 'ACTIVE'
        : 'INVITED';
    if (
      !invitation ||
      invitation.acceptedAt ||
      invitation.user.status !== expectedStatus
    ) {
      throw invalid();
    }
    if (invitation.expiresAt < new Date()) {
      throw new GoneException({
        code: 'INVITATION_EXPIRED',
        message:
          'This link has expired. Ask your administrator to send a new one.',
      });
    }
    return invitation;
  }
}

function invalid() {
  return new NotFoundException({
    code: 'INVITATION_INVALID',
    message: 'This link is not valid or has already been used.',
  });
}

/** j***@example.com, so a response never repeats the whole address. */
function maskEmail(email: string): string {
  const [name, domain] = email.split('@');
  if (!domain) return '***';
  return `${name.slice(0, 1)}***@${domain}`;
}
