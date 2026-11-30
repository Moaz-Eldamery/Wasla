import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  Validate,
} from 'class-validator';
import { IsCairoDay } from '../../../shared/validators.js';

/** `HH:MM`, 24-hour Cairo wall-clock time. */
const WALL_CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Query of `GET /clinics/{clinicId}/slots`: Cairo days, both included. */
export class ScheduleQuery {
  @IsOptional()
  @Validate(IsCairoDay)
  from?: string;

  @IsOptional()
  @Validate(IsCairoDay)
  to?: string;

  @IsOptional()
  @IsUUID()
  doctorId?: string;
}

/** Body of `POST /clinics/{clinicId}/slots`: the same times on each listed day. */
export class CreateSlotsDto {
  @IsUUID()
  doctorId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(14)
  @ArrayUnique()
  @Validate(IsCairoDay, { each: true })
  days: string[];

  @Matches(WALL_CLOCK, { message: 'must be a time written as HH:MM' })
  startTime: string;

  @Matches(WALL_CLOCK, { message: 'must be a time written as HH:MM' })
  endTime: string;

  @IsInt()
  @Min(5)
  @Max(240)
  slotMinutes: number;
}

/** Body of `POST /slots/{slotId}/block` and `/cancel`. */
export class SlotReasonDto {
  @IsString()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @Length(1, 300)
  reason: string;
}
