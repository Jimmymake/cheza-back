import * as fs from 'node:fs';

function readPem(inlineValue?: string, pathValue?: string): string | undefined {
  if (pathValue && fs.existsSync(pathValue)) {
    return fs.readFileSync(pathValue, 'utf8');
  }
  return inlineValue?.replace(/\\n/g, '\n');
}

function csv(value?: string): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export default () => {
  const jwtPrivateKey = readPem(
    process.env.JWT_ACCESS_PRIVATE_KEY,
    process.env.JWT_ACCESS_PRIVATE_KEY_PATH,
  );
  const jwtPublicKey = readPem(
    process.env.JWT_ACCESS_PUBLIC_KEY,
    process.env.JWT_ACCESS_PUBLIC_KEY_PATH,
  );

  return {
    port: Number(process.env.API_PORT ?? 3000),
    /** Reverse proxies in front of the API; 0 when it is reached directly. */
    trustProxy: Number(process.env.TRUST_PROXY ?? 0) || 0,
    apiPrefix: process.env.API_PREFIX ?? '/api/v1',
    nodeEnv: process.env.NODE_ENV ?? 'development',
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    kafka: {
      brokers: csv(process.env.KAFKA_BROKERS ?? 'localhost:9092'),
      clientId: process.env.KAFKA_CLIENT_ID ?? 'cheza-back',
      groupId: process.env.KAFKA_GROUP_ID ?? 'cheza-worker',
      topicPrefix: process.env.KAFKA_TOPIC_PREFIX ?? 'dev',
      topics: csv(process.env.KAFKA_TOPICS ?? 'auth.events,employee.events'),
    },
    jwt: {
      privateKey: jwtPrivateKey,
      publicKey: jwtPublicKey,
      ttl: process.env.JWT_ACCESS_TTL ?? '15m',
      issuer: process.env.JWT_ISSUER ?? 'cheza-back',
      audience: process.env.JWT_AUDIENCE ?? 'cheza-clients',
    },
    refresh: {
      cookieName: process.env.REFRESH_COOKIE_NAME ?? 'refresh_token',
      secure: process.env.REFRESH_COOKIE_SECURE === 'true',
      sameSite:
        (process.env.REFRESH_COOKIE_SAME_SITE as 'strict' | 'lax' | 'none') ??
        'strict',
      ttlDays: Number(process.env.JWT_REFRESH_TTL_DAYS ?? 14),
    },
    corsOrigins: csv(process.env.CORS_ORIGINS),
    app: {
      // Where links in emails point. Defaults to the first allowed web origin.
      frontendUrl:
        process.env.FRONTEND_URL ||
        csv(process.env.CORS_ORIGINS)[0] ||
        'http://localhost:3001',
      inviteTtlHours: Number(process.env.INVITE_TTL_HOURS ?? 72),
    },
    auditGenesisHash:
      process.env.AUDIT_GENESIS_HASH ??
      '0000000000000000000000000000000000000000000000000000000000000000',
    mail: {
      apiUrl:
        process.env.EMAIL_API_URL ?? 'https://email.numberfever.com/send-email',
      apiKey: process.env.EMAIL_API_KEY,
      timeoutMs: Number(process.env.EMAIL_API_TIMEOUT_MS ?? 10_000),
      // 'html' sends the designed ChezaScore email; 'text' the plain words.
      format: process.env.EMAIL_FORMAT === 'text' ? 'text' : 'html',
      logoUrl: emailLogoUrl(),
    },
    platform: {
      apiUrl: process.env.PLATFORM_API_URL || undefined,
      phone: process.env.PLATFORM_API_PHONE || undefined,
      password: process.env.PLATFORM_API_PASSWORD || undefined,
      timeoutMs: Number(process.env.PLATFORM_API_TIMEOUT_MS ?? 10_000),
      // false: only uploaded numbers are sorted into teams. true is reserved
      // for also bringing in every existing ChezaScore player.
      allPlayers: process.env.PLATFORM_ALL_PLAYERS === 'true',
      tokenTtlSeconds: Number(
        process.env.PLATFORM_API_TOKEN_TTL_SECONDS ?? 600,
      ),
    },
  };
};

/**
 * Where emails load the logo from: EMAIL_LOGO_URL, else the frontend's copy.
 * A localhost address is useless inside someone's inbox, so then there is no
 * logo and the name is written out instead.
 */
function emailLogoUrl(): string | undefined {
  if (process.env.EMAIL_LOGO_URL) return process.env.EMAIL_LOGO_URL;
  const frontend = (
    process.env.FRONTEND_URL ??
    process.env.CORS_ORIGINS?.split(',')[0] ??
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  if (!/^https:\/\//.test(frontend)) return undefined;
  return `${frontend}/logo-email.png`;
}
