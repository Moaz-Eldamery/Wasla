import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Validate,
  ValidateNested,
} from 'class-validator';
import { DepartmentKind } from '../../generated/prisma/enums.js';
import { IsCairoDay } from '../../shared/validators.js';
import { KNOWLEDGE_CATEGORIES, type KnowledgeCategory } from './knowledge-base.service.js';
import { AUDIT_ACTIONS, type AuditAction } from './audit-actions.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** `{ ar, en }`, both filled in (the contract's `RequiredText`). */
export class RequiredTextDto {
  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(200)
  ar: string;

  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(200)
  en: string;
}

/** Body of `PUT /admin/departments/{departmentId}`. */
export class DepartmentNameDto {
  @ValidateNested()
  @Type(() => RequiredTextDto)
  name: RequiredTextDto;
}

/** Body of `POST /admin/departments`. */
export class NewDepartmentDto extends DepartmentNameDto {
  @IsEnum(DepartmentKind)
  kind: DepartmentKind;
}

/** Body of `POST /admin/departments/{id}/clinics` and `PUT /admin/clinics/{id}`. */
export class ClinicDto {
  @ValidateNested()
  @Type(() => RequiredTextDto)
  name: RequiredTextDto;

  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(40)
  building: string;

  @IsString()
  @Transform(trim)
  @IsNotEmpty()
  @MaxLength(40)
  floor: string;

  @ValidateNested()
  @Type(() => RequiredTextDto)
  directions: RequiredTextDto;
}

/** Query of `GET /admin/statistics`. */
export class StatisticsQuery {
  @Validate(IsCairoDay)
  from: string;

  @Validate(IsCairoDay)
  to: string;

  @IsOptional()
  @IsUUID()
  departmentId?: string;
}

/** Query of `GET /admin/audit-log`. */
export class AuditLogQuery {
  /** Part of the actor's name or phone number. */
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(100)
  who?: string;

  @IsOptional()
  @IsIn(AUDIT_ACTIONS)
  action?: AuditAction;

  @IsOptional()
  @Validate(IsCairoDay)
  from?: string;

  @IsOptional()
  @Validate(IsCairoDay)
  to?: string;

  /** `nextCursor` from the previous page: the id of its last entry. */
  @IsOptional()
  @Matches(/^[1-9][0-9]{0,18}$/, { message: 'must be a nextCursor from an earlier page' })
  cursor?: string;
}

const trimText = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Body of `POST /admin/approvals/{approvalId}/decision`. A rejection needs a comment. */
export class ApprovalDecisionDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision: 'APPROVED' | 'REJECTED';

  @IsOptional()
  @Transform(trimText)
  @IsString()
  @MaxLength(500)
  comment?: string;
}

/** Query of `GET /admin/approvals`. */
export class ApprovalListQuery {
  @IsOptional()
  @IsIn(['PENDING', 'APPROVED', 'REJECTED'])
  status?: 'PENDING' | 'APPROVED' | 'REJECTED';
}

/** Request body for `POST /admin/chatbot/messages`. */
export class AskChatbotDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 1000)
  question: string;
}

class KnowledgeLocalizedDto {
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  en: string;

  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  ar: string;
}

class KnowledgeTitleDto {
  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  en: string;

  @Transform(trimText)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  ar: string;
}

/** Body of `POST /admin/knowledge-base` and `PUT /admin/knowledge-base/{entryId}`. */
export class KnowledgeEntryDto {
  @IsIn(KNOWLEDGE_CATEGORIES)
  category: KnowledgeCategory;

  @ValidateNested()
  @Type(() => KnowledgeTitleDto)
  title: KnowledgeTitleDto;

  @ValidateNested()
  @Type(() => KnowledgeLocalizedDto)
  content: KnowledgeLocalizedDto;
}

/** Body of a doctor's approve or reject; a rejection should say why. */
export class KnowledgeReviewDto {
  @IsOptional()
  @Transform(trimText)
  @IsString()
  @MaxLength(500)
  comment?: string;
}
