import { Transform } from 'class-transformer';
import { IsString, IsUUID, Length, Validate } from 'class-validator';
import { IsCairoDay } from '../../../shared/validators.js';

/** Body of `POST /clinics/{clinicId}/absences` (KAN-54). Days are Cairo days, both included. */
export class AbsenceDto {
  @IsUUID()
  doctorId: string;

  @Validate(IsCairoDay)
  from: string;

  @Validate(IsCairoDay)
  to: string;

  /** Shown to each patient whose visit is moved. */
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 300)
  reason: string;
}

/** Body of `POST /appointments/{appointmentId}/reassign`. */
export class ReassignDto {
  @IsUUID()
  slotId: string;
}
