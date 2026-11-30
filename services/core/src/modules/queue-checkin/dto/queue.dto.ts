import { IsString, IsUUID, Length } from 'class-validator';
import { Transform } from 'class-transformer';

/** Body of `POST /appointments/{appointmentId}/no-show` and `/move-up`. */
export class ReasonDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 300)
  reason: string;
}

/** Body of `POST /doctors/me/queue/call-next`. */
export class CallNextDto {
  @IsUUID()
  clinicId: string;
}

/** Body of `POST /clinics/{clinicId}/walk-ins`. */
export class WalkInDto {
  @IsUUID()
  patientId: string;

  @IsUUID()
  slotId: string;
}
