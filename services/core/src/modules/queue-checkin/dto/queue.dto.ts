import { IsUUID } from 'class-validator';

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
