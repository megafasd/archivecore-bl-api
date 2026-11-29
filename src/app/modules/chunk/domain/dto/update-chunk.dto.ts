import { ApiProperty } from '@nestjs/swagger';
import { IsString } from 'class-validator';

export class UpdateChunkDto {
  @ApiProperty({
    description:
      "The chunk's corrected text, e.g. a misheard lyric fixed. Re-embedded on save.",
  })
  @IsString({ message: 'content must be a string' })
  content: string;
}
