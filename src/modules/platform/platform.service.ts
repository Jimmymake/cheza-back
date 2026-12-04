import {
  BadGatewayException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '@/redis/redis.service';

const TOKEN_KEY = 'platform:token';
const LOGIN_PATH = '/user/login';
const USERS_PATH = '/user/getAllUsers';
const TRANSACTIONS_PATH = '/wallet/getAllTransactions';
/** Stop using a token this long before the platform says it expires. */
const EXPIRY_MARGIN_SECONDS = 60;

type Query = Record<string, string | number | undefined>;

/** Finds the bearer token in the login response, whichever common shape it has. */
export function extractToken(body: unknown): string | undefined {
  const top = (body ?? {}) as Record<string, unknown>;
  const nested = (top.data ?? {}) as Record<string, unknown>;
  for (const source of [top, nested]) {
    for (const key of ['token', 'accessToken', 'access_token']) {
      const value = source[key];
      if (typeof value === 'string' && value) return value;
    }
  }
  return undefined;
}

/** Seconds until a JWT expires, or undefined when the token is not a JWT. */
export function secondsUntilExpiry(token: string, now = Date.now()) {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { exp?: unknown };
    if (typeof payload.exp !== 'number') return undefined;
    return Math.floor(payload.exp - now / 1000);
  } catch {
    return undefined;
  }
}

/**
 * Server-side client for the ChezaScore platform API.
 *
 * Logs in with a service account, keeps the bearer token in Redis, and logs in
 * again when the platform rejects it. The token and the password never leave
 * this process and are never written to the logs.
 */
@Injectable()
export class PlatformService {
  private readonly logger = new Logger(PlatformService.name);
  private readonly apiUrl?: string;
  private readonly phone?: string;
  private readonly password?: string;
  private readonly timeoutMs: number;
  private readonly tokenTtlSeconds: number;
  private loginInFlight?: Promise<string>;

  constructor(
    configService: ConfigService,
    private readonly redis: RedisService,
  ) {
    this.apiUrl = configService
      .get<string>('platform.apiUrl')
      ?.replace(/\/+$/, '');
    this.phone = configService.get<string>('platform.phone');
    this.password = configService.get<string>('platform.password');
    this.timeoutMs = configService.get<number>('platform.timeoutMs') ?? 10_000;
    this.tokenTtlSeconds =
      configService.get<number>('platform.tokenTtlSeconds') ?? 600;
  }

  isConfigured(): boolean {
    return Boolean(this.apiUrl && this.phone && this.password);
  }

  /** The platform user with this phone number (07…, 254… and +254… all work). */
  findUserByPhone(phone: string) {
    return this.get(USERS_PATH, { search: phone });
  }

  /** Everyone who signed up with this referral code. */
  listSignupsByReferralCode(code: string, page = 1, limit = 20) {
    return this.get(USERS_PATH, { search: code, page, limit });
  }

  /** The platform user who owns this referral code. */
  findReferralCodeOwner(code: string) {
    return this.get(USERS_PATH, { referralCode: code });
  }

  /**
   * One page of every wallet transaction on the platform, newest first. The
   * platform ignores any filter here, so callers page through and pick out
   * what they need. At most 100 per page.
   */
  listTransactions(page = 1, limit = 100) {
    return this.get(TRANSACTIONS_PATH, { page, limit });
  }

  private async get(path: string, query: Query): Promise<unknown> {
    this.assertConfigured();
    const url = new URL(`${this.apiUrl}${path}`);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let response = await this.send(url, await this.token());
    if (response.status === 401) {
      // The cached token was revoked or expired early: log in once and retry.
      await this.redis.del(TOKEN_KEY);
      response = await this.send(url, await this.token());
    }

    if (!response.ok) {
      this.logger.error(`Platform request failed (status ${response.status})`);
      throw this.unavailable();
    }
    return this.json(response);
  }

  private send(url: URL, token: string) {
    return this.http(url, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
  }

  private async token(): Promise<string> {
    const cached = await this.redis.get(TOKEN_KEY);
    if (cached) return cached;
    // Share one login between requests that arrive at the same moment.
    this.loginInFlight ??= this.login().finally(() => {
      this.loginInFlight = undefined;
    });
    return this.loginInFlight;
  }

  private async login(): Promise<string> {
    const response = await this.http(new URL(`${this.apiUrl}${LOGIN_PATH}`), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ phone: this.phone, password: this.password }),
    });

    if (!response.ok) {
      this.logger.error(`Platform login was rejected (status ${response.status})`);
      throw new BadGatewayException({
        code: 'PLATFORM_LOGIN_FAILED',
        message: 'Could not sign in to the ChezaScore platform',
      });
    }

    const token = extractToken(await this.json(response));
    if (!token) {
      this.logger.error('Platform login response did not contain a token');
      throw new BadGatewayException({
        code: 'PLATFORM_LOGIN_FAILED',
        message: 'Could not sign in to the ChezaScore platform',
      });
    }

    const lifetime = secondsUntilExpiry(token) ?? this.tokenTtlSeconds;
    const ttl = lifetime - EXPIRY_MARGIN_SECONDS;
    if (ttl > 0) await this.redis.set(TOKEN_KEY, token, ttl);
    return token;
  }

  private async http(url: URL, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      const reason = error instanceof Error ? error.name : 'unknown error';
      this.logger.error(`Platform request did not complete (${reason})`);
      throw this.unavailable();
    } finally {
      clearTimeout(timer);
    }
  }

  private async json(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      this.logger.error('Platform response was not valid JSON');
      throw this.unavailable();
    }
  }

  private assertConfigured() {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException({
        code: 'PLATFORM_NOT_CONFIGURED',
        message: 'The ChezaScore platform connection is not configured',
      });
    }
  }

  private unavailable() {
    return new BadGatewayException({
      code: 'PLATFORM_UNAVAILABLE',
      message: 'The ChezaScore platform did not respond as expected',
    });
  }
}
