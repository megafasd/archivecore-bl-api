import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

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
}
