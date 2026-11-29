import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

/** A correction proposed in chat and confirmed by the user. */
export class ReplaceChunkTextDto {
  @ApiProperty({ description: 'Exact text to replace (every occurrence)' })
  @IsString({ message: 'before and after must be strings' })
  @IsNotEmpty({ message: 'before and after must be strings' })
  before: string;

  @ApiProperty({ description: 'Replacement text' })
  @IsString({ message: 'before and after must be strings' })
  after: string;
}
