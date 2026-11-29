import { Module } from '@nestjs/common';
import { OllamaService } from './domain/services/ollama.service';
import { WhisperService } from './domain/services/whisper.service';

/**
 * Clients of the AI runtimes: Ollama (embeddings, chat, vision captions, tone)
 * and the Whisper server (speech to text). Like the reference project's common services, these
 * are infrastructure adapters and are injected as concrete classes.
 */
@Module({
  providers: [OllamaService, WhisperService],
  exports: [OllamaService, WhisperService],
})
export class AiModule {}
