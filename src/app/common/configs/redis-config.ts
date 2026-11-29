import { ClientProviderOptions, Transport } from '@nestjs/microservices';
import { EVENT_BUS_CLIENT } from '../constants/event.constants';
import { loadConfig } from './app.config';

export const redisConnection = () => {
  const c = loadConfig();
  return { host: c.redisHost, port: c.redisPort };
};

/**
 * Keep reconnecting after Redis goes away (a restart, a recreated
 * container). Without retryAttempts, Nest's Redis transport gives up on the
 * first disconnect: events stop flowing (document.progress, document.deleted)
 * until the app is restarted. BullMQ reconnects on its own.
 */
export const REDIS_RETRY = {
  retryAttempts: Number.MAX_SAFE_INTEGER,
  retryDelay: 2000,
};

/** The Redis client EventBusService publishes with. */
export const eventBusClient = (): ClientProviderOptions => ({
  name: EVENT_BUS_CLIENT,
  transport: Transport.REDIS,
  options: { ...redisConnection(), ...REDIS_RETRY },
});

/**
 * BullMQ settings shared by producer and consumer. The key prefix keeps this
 * app's queue apart from any other BullMQ app on the same Redis.
 */
export const bullOptions = () => ({
  connection: redisConnection(),
  prefix: 'rag',
});
