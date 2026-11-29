import { Global, Module } from '@nestjs/common';
import { ClientsModule } from '@nestjs/microservices';
import { APP_CONFIG, loadConfig } from './configs/app.config';
import { eventBusClient } from './configs/redis-config';
import { EventBusService } from './services/event-bus.service';
import { StorageService } from './services/storage.service';

/** Config, file storage and the event bus, shared by every feature module. */
@Global()
@Module({
  imports: [
    ClientsModule.registerAsync([
      { name: eventBusClient().name, useFactory: () => eventBusClient() },
    ]),
  ],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    StorageService,
    EventBusService,
  ],
  exports: [APP_CONFIG, StorageService, EventBusService],
})
export class CommonModule {}
