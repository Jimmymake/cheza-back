import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  API_PORT: Joi.number().default(3000),
  API_PREFIX: Joi.string().default('/api/v1'),

  DATABASE_URL: Joi.string().uri().required(),
  REDIS_URL: Joi.string().uri().default('redis://localhost:6379'),

  KAFKA_BROKERS: Joi.string().default('localhost:9092'),
  KAFKA_CLIENT_ID: Joi.string().default('cheza-back'),
  KAFKA_GROUP_ID: Joi.string().default('cheza-worker'),
  KAFKA_TOPIC_PREFIX: Joi.string().default('dev'),
  KAFKA_TOPICS: Joi.string().default('auth.events,employee.events'),

  JWT_ACCESS_PRIVATE_KEY: Joi.string().optional(),
  JWT_ACCESS_PUBLIC_KEY: Joi.string().optional(),
  JWT_ACCESS_PRIVATE_KEY_PATH: Joi.string().optional(),
  JWT_ACCESS_PUBLIC_KEY_PATH: Joi.string().optional(),
  JWT_ACCESS_TTL: Joi.string().default('15m'),
  JWT_REFRESH_TTL: Joi.string().default('14d'),
  JWT_REFRESH_TTL_DAYS: Joi.number().default(14),
  JWT_ISSUER: Joi.string().default('cheza-back'),
  JWT_AUDIENCE: Joi.string().default('cheza-clients'),

  REFRESH_COOKIE_NAME: Joi.string().default('refresh_token'),
  REFRESH_COOKIE_SECURE: Joi.boolean().default(false),
  REFRESH_COOKIE_SAME_SITE: Joi.string()
    .valid('strict', 'lax', 'none')
    .default('strict'),

  CORS_ORIGINS: Joi.string().allow('').default(''),
  RATE_LIMIT_MAX: Joi.number().default(300),
  RATE_LIMIT_WINDOW_MS: Joi.number().default(60000),
  AUDIT_GENESIS_HASH: Joi.string().default(
    '0000000000000000000000000000000000000000000000000000000000000000',
  ),
  AUDIT_RETENTION_MONTHS: Joi.number().default(24),
  DEFAULT_ORGANIZATION_NAME: Joi.string().default('Cheza'),
  DEFAULT_ORGANIZATION_SLUG: Joi.string().default('cheza'),
  SUPER_ADMIN_EMAIL: Joi.string()
    .email({ tlds: { allow: false } })
    .optional(),
  SUPER_ADMIN_PASSWORD: Joi.string().min(8).optional(),
  SUPER_ADMIN_FIRST_NAME: Joi.string().optional(),
  SUPER_ADMIN_LAST_NAME: Joi.string().optional(),
}).unknown(true);
