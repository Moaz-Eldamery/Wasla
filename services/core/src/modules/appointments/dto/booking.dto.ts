import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Validate,
  ValidateNested,
} from 'class-validator';
import { DepartmentKind } from '../../../generated/prisma/enums.js';
import { IsCairoDay } from '../../../shared/validators.js';

/** Body of `POST /appointments`. */
export class BookAppointmentDto {
  @IsUUID()
  slotId: string;
}

/** Body of `POST /appointments/{appointmentId}/reschedule`. */
export class RescheduleAppointmentDto {
  @IsUUID()
  slotId: string;
}

/** Query of `GET /departments`. */
export class DepartmentsQuery {
  @IsOptional()
  @IsEnum(DepartmentKind)
  kind?: DepartmentKind;
}

/** Query of `GET /doctors/{doctorId}/slots`: Cairo days, both included. */
export class FreeSlotsQuery {
  @IsOptional()
  @Validate(IsCairoDay)
  from?: string;

  @IsOptional()
  @Validate(IsCairoDay)
  to?: string;
}

/** Query of `GET /me/appointments`. */
export class MyAppointmentsQuery {
  @IsOptional()
  @IsIn(['upcoming', 'past'])
  when?: 'upcoming' | 'past';
}

/** A `?date=` query: one Cairo day. Defaults to today. */
export class DayQuery {
  @IsOptional()
  @Validate(IsCairoDay)
  date?: string;
}

/** An earlier message of the symptom-checker conversation, as the app showed it. */
export class ConversationTurnDto {
  @IsIn(['patient', 'assistant'])
  role: 'patient' | 'assistant';

  @IsString()
  @Length(1, 1000)
  text: string;
}

/** Body of `POST /assistant/symptom-check`. */
export class SymptomCheckDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 1000)
  symptoms: string;

  /** The conversation so far, oldest first. The app keeps it; the server stores nothing. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => ConversationTurnDto)
  history?: ConversationTurnDto[];
}
