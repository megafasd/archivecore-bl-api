import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { DocumentProgressEvent } from 'src/app/common/constants/event.constants';

/** Data of each `status` server-sent event (documented for Swagger). */
export class DocumentProgressEventDto implements DocumentProgressEvent {
  @ApiProperty() documentId: string;
  @ApiProperty({
    example: 'transcribing',
    description:
      'queued | extracting | transcribing | captioning | analyzing | embedding | ready | failed',
  })
  status: string;
  @ApiPropertyOptional({ description: '0..1 within the current stage' })
  progress?: number;
  @ApiPropertyOptional() message?: string;
  @ApiPropertyOptional() error?: string;
  @ApiPropertyOptional() durationMs?: number;
}
