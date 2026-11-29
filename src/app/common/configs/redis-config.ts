import { ClientProviderOptions, Transport } from '@nestjs/microservices';
import { EVENT_BUS_CLIENT } from '../constants/event.constants';
import { loadConfig } from './app.config';

export const redisConnection = () => {
  const c = loadConfig();
  return { host: c.redisHost, port: c.redisPort };
};

/** The Redis client EventBusService publishes with. */
export const eventBusClient = (): ClientProviderOptions => ({
  name: EVENT_BUS_CLIENT,
  transport: Transport.REDIS,
  options: redisConnection(),
});

/**
 * BullMQ settings shared by producer and consumer. The key prefix keeps this
 * app's queue apart from any other BullMQ app on the same Redis.
 */
export const bullOptions = () => ({
  connection: redisConnection(),
  prefix: 'rag',
});
