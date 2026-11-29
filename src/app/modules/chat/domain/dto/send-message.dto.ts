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
} from 'class-validator';
import { PERSONALITY_IDS } from '../utils/personality.util';
import type { Personality } from '../utils/personality.util';

export class SendMessageDto {
  @ApiProperty({ example: 'What does the speaker say about pricing?' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'content is required' })
  @IsNotEmpty({ message: 'content is required' })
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
    default: false,
    description:
      'Apply a confident correction (or stated fact) from this message without asking, and send correction-applied. Normal mode sets it; Developer mode confirms on a card instead.',
  })
  @IsOptional()
  @IsBoolean({ message: 'applyCorrections must be a boolean' })
  applyCorrections = false;
}
