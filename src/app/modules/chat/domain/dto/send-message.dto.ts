import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { PERSONALITY_IDS } from '../utils/personality.util';
import type { Personality } from '../utils/personality.util';

/**
 * Longest message accepted (characters, ~2k tokens). A longer paste would use
 * up the prompt budget, leaving no room for excerpts, and Ollama would then
 * silently cut the start of the prompt.
 */
export const MAX_MESSAGE_CHARS = 8000;

export class SendMessageDto {
  @ApiProperty({
    example: 'What does the speaker say about pricing?',
    maxLength: MAX_MESSAGE_CHARS,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'content is required' })
  @IsNotEmpty({ message: 'content is required' })
  @MaxLength(MAX_MESSAGE_CHARS, {
    message: `content must be at most ${MAX_MESSAGE_CHARS} characters`,
  })
  content: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    description:
      'Attachments of this conversation sent with the message; the answer focuses on them.',
  })
  @IsOptional()
  @IsArray({ message: 'attachmentIds must be an array of UUIDs' })
  @IsUUID('all', {
    each: true,
    message: 'attachmentIds must be an array of UUIDs',
  })
  attachmentIds: string[] = [];

  @ApiPropertyOptional({
    enum: PERSONALITY_IDS,
    default: 'neutral',
    description: 'Tone of the answer. Facts and citations do not change.',
  })
  @IsOptional()
  @IsIn(PERSONALITY_IDS, {
    message: `personality must be one of ${PERSONALITY_IDS.join(', ')}`,
  })
  personality: Personality = 'neutral';

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'Apply a confident correction (or stated fact) from this message without asking, and send correction-applied. Normal mode sets it; Developer mode confirms on a card instead.',
  })
  @IsOptional()
  @IsBoolean({ message: 'applyCorrections must be a boolean' })
  applyCorrections: boolean = false;
}
