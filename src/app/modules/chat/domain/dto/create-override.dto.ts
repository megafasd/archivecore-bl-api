import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';

/** Longest wording an override holds: a correction is a phrase, not a passage. */
export const MAX_OVERRIDE_CHARS = 2000;

/** A correction this conversation reads into a library chunk; the chunk is unchanged. */
export class CreateOverrideDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'chunkId must be a UUID' })
  chunkId: string;

  @ApiProperty({ description: 'Wording in the chunk, as stored' })
  @IsString({ message: 'before and after must be strings' })
  @IsNotEmpty({ message: 'before must not be empty' })
  @MaxLength(MAX_OVERRIDE_CHARS)
  before: string;

  @ApiProperty({ description: 'How this conversation should read it' })
  @IsString({ message: 'before and after must be strings' })
  @MaxLength(MAX_OVERRIDE_CHARS)
  after: string;
}
