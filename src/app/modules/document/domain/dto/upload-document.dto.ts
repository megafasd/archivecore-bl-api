import { ApiProperty } from '@nestjs/swagger';

/** Multipart body of an upload (documented for Swagger; Multer parses it). */
export class UploadDocumentDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'Text (txt, md, pdf), audio or video file',
  })
  file: unknown;
}
