import { ApiProperty } from '@nestjs/swagger';
import { IsString } from 'class-validator';

export class UpdateDocumentNoteDto {
  @ApiProperty({
    description:
      'What the user knows about the file (artist, speaker, a correction). At most 500 characters; empty clears it.',
    example: 'Speaker: Dr. Ana Reyes',
  })
  @IsString({ message: 'note must be a string' })
  note: string;
}
