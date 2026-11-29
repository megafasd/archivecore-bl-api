import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { MAX_CONTENT_LENGTH } from '../services/chunk.service';

/** A correction proposed in chat and confirmed by the user. */
export class ReplaceChunkTextDto {
  @ApiProperty({ description: 'Exact text to replace' })
  @IsString({ message: 'before and after must be strings' })
  @IsNotEmpty({ message: 'before and after must be strings' })
  @MaxLength(MAX_CONTENT_LENGTH)
  before: string;

  @ApiProperty({ description: 'Replacement text' })
  @IsString({ message: 'before and after must be strings' })
  @MaxLength(MAX_CONTENT_LENGTH)
  after: string;

  @ApiPropertyOptional({
    description:
      'Character offsets of the occurrences to replace (from the proposal, or from a previous replace for an undo). Without them, `before` must occur exactly once.',
    type: [Number],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(0, { each: true })
  starts?: number[];
}
