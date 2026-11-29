import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';

export class CreateConversationDto {
  @ApiPropertyOptional({
    description:
      'Empty = "New chat"; the first message renames it to its opening words.',
  })
  @IsOptional()
  @IsString({ message: 'title must be a string' })
  title?: string;
}
