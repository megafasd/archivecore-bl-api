import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export class ListDocumentsQueryDto {
  @ApiPropertyOptional({
    enum: ['library', 'conversation'],
    default: 'library',
  })
  @IsOptional()
  @IsIn(['library', 'conversation'], {
    message: 'scope must be library or conversation',
  })
  scope: 'library' | 'conversation' = 'library';
}
