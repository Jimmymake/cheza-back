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
    apiPrefix: process.env.API_PREFIX ?? '/api/v1',
    nodeEnv: process.env.NODE_ENV ?? 'development',
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
    kafka: {
      brokers: csv(process.env.KAFKA_BROKERS ?? 'localhost:9092'),
      clientId: process.env.KAFKA_CLIENT_ID ?? 'cheza-back',
      groupId: process.env.KAFKA_GROUP_ID ?? 'cheza-worker',
      topicPrefix: process.env.KAFKA_TOPIC_PREFIX ?? 'dev',
      topics: csv(
        process.env.KAFKA_TOPICS ?? 'auth.events,employee.events',
      ),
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
    auditGenesisHash:
      process.env.AUDIT_GENESIS_HASH ??
      '0000000000000000000000000000000000000000000000000000000000000000',
  };
};
