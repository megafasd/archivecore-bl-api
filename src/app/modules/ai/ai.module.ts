import { Module } from '@nestjs/common';
import { OllamaService } from './domain/services/ollama.service';
import { RerankerService } from './domain/services/reranker.service';
import { WhisperService } from './domain/services/whisper.service';

/**
 * Clients of the AI runtimes: Ollama (embeddings, chat, vision captions, tone),
 * the Whisper server (speech to text) and the optional reranker (TEI). Like the
 * reference project's common services, these are infrastructure adapters and are injected as
 * concrete classes.
 */
@Module({
  providers: [OllamaService, WhisperService, RerankerService],
  exports: [OllamaService, WhisperService, RerankerService],
})
export class AiModule {}
