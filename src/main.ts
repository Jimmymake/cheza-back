import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  // An uploaded sheet of phone numbers is bigger than the 100kb default.
  app.useBodyParser('json', { limit: '2mb' });
  const logger = new Logger('Bootstrap');
  app.useLogger(logger);

  const config = app.get(ConfigService);
  const prefix = config.get<string>('apiPrefix') ?? '/api/v1';
  const port = config.get<number>('port') ?? 3000;
  const origins = config.get<string[]>('corsOrigins') ?? [];

  // Behind a reverse proxy the caller's address arrives in a header. The
  // office-address check for attendance needs the real one, so say how many
  // proxies stand in front (TRUST_PROXY=1 for a single nginx).
  const trustProxy = config.get<number>('trustProxy') ?? 0;
  if (trustProxy > 0) app.set('trust proxy', trustProxy);

  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.setGlobalPrefix(prefix.replace(/^\//, ''));
  app.enableCors({
    origin: origins.length > 0 ? origins : true,
    credentials: true,
    // Lets the browser app read the file name of CSV exports.
    exposedHeaders: ['Content-Disposition'],
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('ChezaScore API')
    .setDescription('Multi-company internal system and employee management API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(port);
  logger.log(`API listening on port ${port}${prefix}`);
}

void bootstrap();
