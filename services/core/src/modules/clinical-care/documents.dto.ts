import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { DocumentKind } from '../../generated/prisma/enums.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Body of `POST /doctors/me/document-templates` and `PUT .../{templateId}` (KAN-57). */
export class DocumentTemplateDto {
  @IsEnum(DocumentKind)
  kind: DocumentKind;

  @Transform(trim)
  @IsString()
  @Length(1, 120)
  title: string;

  @Transform(trim)
  @IsString()
  @Length(1, 10000)
  body: string;
}

/** Body of `POST /appointments/{appointmentId}/documents`: the text as the doctor finished it. */
export class IssueDocumentDto extends DocumentTemplateDto {
  /** The template it started from, if any; must be one of the doctor's own. */
  @IsOptional()
  @IsUUID()
  templateId?: string;
}
