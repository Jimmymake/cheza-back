import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { Public } from '@/common/decorators/public.decorator';
import { AllowBeforeCheckIn } from '@/common/decorators/allow-before-check-in.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AuthUser } from '@/types/auth-user.interface';
import { AuthService, RequestContext } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { SwitchOrganizationDto } from './dto/switch-organization.dto';
import { ResendCodeDto, VerifyLoginDto } from './dto/two-step.dto';

@ApiTags('auth')
@AllowBeforeCheckIn()
@Controller('auth')
export class AuthController {
  private readonly cookieName: string;
  private readonly cookieSecure: boolean;
  private readonly cookieSameSite: 'strict' | 'lax' | 'none';
  private readonly cookieMaxAge: number;

  constructor(
    private readonly authService: AuthService,
    configService: ConfigService,
  ) {
    this.cookieName =
      configService.get<string>('refresh.cookieName') ?? 'refresh_token';
    this.cookieSecure = configService.get<boolean>('refresh.secure') ?? false;
    this.cookieSameSite =
      configService.get<'strict' | 'lax' | 'none'>('refresh.sameSite') ??
      'strict';
    this.cookieMaxAge =
      (configService.get<number>('refresh.ttlDays') ?? 14) *
      24 *
      60 *
      60 *
      1000;
  }

  @Public()
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.login(dto, this.context(request));
    if ('twoStep' in result) {
      // Not signed in yet: no cookie, no tokens, only where the code went.
      return {
        data: { twoStep: result.twoStep },
        message: 'A sign-in code was sent by email',
      };
    }
    response.cookie(this.cookieName, result.refreshToken, this.cookieOptions());
    return {
      data: {
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        user: result.user,
      },
      message: 'Login successful',
    };
  }

  /** The second step of signing in: the code from the email. */
  @Public()
  @Post('login/verify')
  async verifyLogin(
    @Body() dto: VerifyLoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.verifyLogin(
      dto,
      this.context(request),
    );
    response.cookie(this.cookieName, result.refreshToken, this.cookieOptions());
    return {
      data: {
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        user: result.user,
      },
      message: 'Login successful',
    };
  }

  @Public()
  @Post('login/resend')
  async resendLoginCode(@Body() dto: ResendCodeDto) {
    return {
      data: { twoStep: await this.authService.resendLoginCode(dto) },
      message: 'A new sign-in code was sent by email',
    };
  }

  @Public()
  @Post('refresh')
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = request.cookies?.[this.cookieName];
    if (!token) {
      return {
        error: {
          code: 'REFRESH_TOKEN_MISSING',
          message: 'Refresh cookie is missing',
          requestId: request.requestId,
        },
      };
    }

    const result = await this.authService.refresh(token, this.context(request));
    response.cookie(this.cookieName, result.refreshToken, this.cookieOptions());
    return {
      data: {
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
      },
      message: 'Token refreshed',
    };
  }

  @ApiBearerAuth()
  @Post('logout')
  async logout(
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.authService.logout(user, this.context(request));
    response.clearCookie(this.cookieName, { path: '/api/v1/auth' });
    return { message: 'Logged out' };
  }

  @ApiBearerAuth()
  @Post('logout-all')
  async logoutAll(
    @CurrentUser() user: AuthUser,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.authService.logoutAll(user, this.context(request));
    response.clearCookie(this.cookieName, { path: '/api/v1/auth' });
    return { message: 'All sessions logged out' };
  }

  @ApiBearerAuth()
  @Post('change-password')
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
    @Req() request: Request,
  ) {
    await this.authService.changePassword(user, dto, this.context(request));
    return { message: 'Password changed' };
  }

  @ApiBearerAuth()
  @Post('switch-organization')
  async switchOrganization(
    @CurrentUser() user: AuthUser,
    @Body() dto: SwitchOrganizationDto,
    @Req() request: Request,
  ) {
    const result = await this.authService.switchOrganization(
      user,
      dto.organizationId,
      this.context(request),
    );
    return {
      data: {
        accessToken: result.accessToken,
        organizationId: result.organizationId,
        roles: result.roles,
      },
      message: 'Organization switched',
    };
  }

  @ApiBearerAuth()
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.authService.me(user);
  }

  @ApiBearerAuth()
  @Get('organizations')
  organizations(@CurrentUser() user: AuthUser) {
    return this.authService.organizations(user.userId);
  }

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: this.cookieSecure,
      sameSite: this.cookieSameSite,
      path: '/api/v1/auth',
      maxAge: this.cookieMaxAge,
    } as const;
  }

  private context(request: Request): RequestContext {
    return {
      ipAddress: request.ip ?? null,
      userAgent: request.headers['user-agent'] ?? null,
      requestId: request.requestId,
    };
  }
}
