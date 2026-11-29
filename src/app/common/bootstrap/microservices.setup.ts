import { INestApplication } from '@nestjs/common';
import { Transport } from '@nestjs/microservices';
import { REDIS_RETRY, redisConnection } from '../configs/redis-config';

/**
 * Listens on the Redis event bus (document.progress, document.deleted).
 * The business layer serves no gRPC: it is a client of the service layer only.
 */
export async function setupMicroservices(app: INestApplication) {
  app.connectMicroservice({
    transport: Transport.REDIS,
    options: { ...redisConnection(), ...REDIS_RETRY },
  });
  await app.startAllMicroservices();
}
