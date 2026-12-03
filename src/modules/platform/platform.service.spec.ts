import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import {
  BadGatewayException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PlatformService,
  extractToken,
  secondsUntilExpiry,
} from './platform.service';

const PASSWORD = 'service-account-password';

function jwt(expiresInSeconds: number): string {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return `${part({ alg: 'none' })}.${part({ exp })}.signature`;
}

/** A stand-in for the ChezaScore platform, driven by the real `fetch`. */
function fakePlatform() {
  const state = {
    logins: 0,
    loginStatus: 200,
    issue: () => `token-${state.logins}`,
    valid: new Set<string>(),
    alwaysReject: false,
    delayMs: 0,
    requests: [] as Array<{ url: string; authorization?: string }>,
    loginBodies: [] as unknown[],
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const reply = (status: number, body: unknown) =>
        setTimeout(() => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(typeof body === 'string' ? body : JSON.stringify(body));
        }, state.delayMs);

      if (req.method === 'POST' && req.url === '/api/v1/user/login') {
        state.logins += 1;
        state.loginBodies.push(JSON.parse(Buffer.concat(chunks).toString()));
        if (state.loginStatus !== 200) return reply(state.loginStatus, {});
        const token = state.issue();
        state.valid.add(token);
        return reply(200, { data: { token } });
      }

      state.requests.push({
        url: req.url ?? '',
        authorization: req.headers.authorization,
      });
      const token = req.headers.authorization?.replace('Bearer ', '') ?? '';
      if (state.alwaysReject || !state.valid.has(token)) return reply(401, {});
      return reply(200, { users: [{ id: 7 }], total: 1 });
    });
  });

  return { server, state };
}

function fakeRedis() {
  const store = new Map<string, { value: string; ttl?: number }>();
  return {
    store,
    get: jest.fn(async (key: string) => store.get(key)?.value ?? null),
    set: jest.fn(async (key: string, value: string, ttl?: number) => {
      store.set(key, { value, ttl });
    }),
    del: jest.fn(async (key: string) => {
      store.delete(key);
    }),
  };
}

describe('PlatformService', () => {
  let platform: ReturnType<typeof fakePlatform>;
  let baseUrl: string;
  let errors: jest.SpyInstance;

  beforeEach(async () => {
    platform = fakePlatform();
    await new Promise<void>((done) => platform.server.listen(0, done));
    const { port } = platform.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/api/v1/`;
    errors = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(async () => {
    errors.mockRestore();
    await new Promise((done) => platform.server.close(done));
  });

  function createService(overrides: Record<string, unknown> = {}) {
    const redis = fakeRedis();
    const service = new PlatformService(
      new ConfigService({
        platform: {
          apiUrl: baseUrl,
          phone: '0711000000',
          password: PASSWORD,
          timeoutMs: 1_000,
          tokenTtlSeconds: 600,
          ...overrides,
        },
      }),
      redis as never,
    );
    return { service, redis };
  }

  it('signs in with the service account and sends the bearer token', async () => {
    const { service } = createService();

    const result = await service.findUserByPhone('+254712345678');

    expect(result).toEqual({ users: [{ id: 7 }], total: 1 });
    expect(platform.state.loginBodies).toEqual([
      { phone: '0711000000', password: PASSWORD },
    ]);
    expect(platform.state.requests).toEqual([
      {
        url: '/api/v1/user/getAllUsers?search=%2B254712345678',
        authorization: 'Bearer token-1',
      },
    ]);
  });

  it('builds the referral code queries the platform documents', async () => {
    const { service } = createService();

    await service.findReferralCodeOwner('3CDBJQKW');
    await service.listSignupsByReferralCode('3CDBJQKW', 2, 50);
    await service.listSignupsByReferralCode('3CDBJQKW');

    expect(platform.state.requests.map((request) => request.url)).toEqual([
      '/api/v1/user/getAllUsers?referralCode=3CDBJQKW',
      '/api/v1/user/getAllUsers?search=3CDBJQKW&page=2&limit=50',
      '/api/v1/user/getAllUsers?search=3CDBJQKW&page=1&limit=20',
    ]);
  });

  it('keeps the token in Redis and reuses it', async () => {
    const { service, redis } = createService();

    await service.findUserByPhone('0712345678');
    await service.findUserByPhone('0712345679');

    expect(platform.state.logins).toBe(1);
    // 600 seconds configured, minus the one-minute safety margin.
    expect(redis.store.get('platform:token')).toEqual({
      value: 'token-1',
      ttl: 540,
    });
  });

  it('signs in once when several lookups start together', async () => {
    const { service } = createService();

    await Promise.all([
      service.findUserByPhone('0712345678'),
      service.findUserByPhone('0712345679'),
      service.findReferralCodeOwner('3CDBJQKW'),
    ]);

    expect(platform.state.logins).toBe(1);
  });

  it('signs in again and retries once when the token is rejected', async () => {
    const { service, redis } = createService();
    await service.findUserByPhone('0712345678');
    platform.state.valid.clear();

    const result = await service.findUserByPhone('0712345678');

    expect(result).toEqual({ users: [{ id: 7 }], total: 1 });
    expect(platform.state.logins).toBe(2);
    expect(redis.store.get('platform:token')?.value).toBe('token-2');
  });

  it('gives up after one retry instead of looping', async () => {
    const { service } = createService();
    platform.state.alwaysReject = true;

    await expect(service.findUserByPhone('0712345678')).rejects.toBeInstanceOf(
      BadGatewayException,
    );
    expect(platform.state.logins).toBe(2);
    expect(platform.state.requests).toHaveLength(2);
  });

  it('caches a JWT only until shortly before it expires', async () => {
    const { service, redis } = createService();
    platform.state.issue = () => jwt(3600);

    await service.findUserByPhone('0712345678');

    const ttl = redis.store.get('platform:token')?.ttl ?? 0;
    expect(ttl).toBeGreaterThan(3530);
    expect(ttl).toBeLessThanOrEqual(3540);
  });

  it('does not cache a token that is about to expire', async () => {
    const { service, redis } = createService();
    platform.state.issue = () => jwt(30);

    await service.findUserByPhone('0712345678');

    expect(redis.set).not.toHaveBeenCalled();
  });

  it('reports a rejected sign-in without leaking the password', async () => {
    const { service } = createService();
    platform.state.loginStatus = 403;

    const error = await service.findUserByPhone('0712345678').catch((e: BadGatewayException) => e) as BadGatewayException;

    expect(error).toBeInstanceOf(BadGatewayException);
    expect(error.getResponse()).toMatchObject({ code: 'PLATFORM_LOGIN_FAILED' });
    expect(platform.state.requests).toHaveLength(0);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain('403');
    expect(logged).not.toContain(PASSWORD);
    expect(JSON.stringify(error.getResponse())).not.toContain(PASSWORD);
  });

  it('never logs the bearer token', async () => {
    const { service } = createService();
    platform.state.alwaysReject = true;

    await service.findUserByPhone('0712345678').catch(() => undefined);

    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/token-\d/);
  });

  it('fails cleanly when the platform is too slow', async () => {
    const { service } = createService({ timeoutMs: 50 });
    platform.state.delayMs = 300;

    const error = await service.findUserByPhone('0712345678').catch((e: BadGatewayException) => e) as BadGatewayException;

    expect(error).toBeInstanceOf(BadGatewayException);
    expect(error.getResponse()).toMatchObject({ code: 'PLATFORM_UNAVAILABLE' });
  });

  it('makes no network call when it is not configured', async () => {
    const { service } = createService({ password: undefined });

    expect(service.isConfigured()).toBe(false);
    await expect(service.findUserByPhone('0712345678')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(platform.state.logins).toBe(0);
  });
});

describe('extractToken', () => {
  it.each([
    [{ token: 'a' }, 'a'],
    [{ accessToken: 'b' }, 'b'],
    [{ access_token: 'c' }, 'c'],
    [{ data: { token: 'd' } }, 'd'],
    [{ data: { accessToken: 'e' } }, 'e'],
    [{ message: 'ok' }, undefined],
    [null, undefined],
  ])('reads %j', (body, expected) => {
    expect(extractToken(body)).toBe(expected);
  });
});

describe('secondsUntilExpiry', () => {
  it('returns undefined for a token that is not a JWT', () => {
    expect(secondsUntilExpiry('opaque-token')).toBeUndefined();
  });
});
