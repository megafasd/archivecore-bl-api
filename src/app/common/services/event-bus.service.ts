import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { lastValueFrom } from 'rxjs';
import { EVENT_BUS_CLIENT } from '../constants/event.constants';

@Injectable()
export class EventBusService {
  private readonly logger = new Logger(EventBusService.name);

  constructor(@Inject(EVENT_BUS_CLIENT) private readonly client: ClientProxy) {}

  /** Publishes and waits for Redis to accept it. Failures are logged, not thrown. */
  async publish(event: string, payload: object): Promise<void> {
    try {
      await lastValueFrom(this.client.emit(event, payload), {
        defaultValue: undefined,
      });
    } catch (e) {
      this.logger.error(`could not publish ${event}: ${(e as Error).message}`);
    }
  }
}
