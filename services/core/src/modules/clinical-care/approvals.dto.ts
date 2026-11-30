import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Body of `POST /appointments/{appointmentId}/approvals` (KAN-59). No clinical notes: admins read it. */
export class ApprovalRequestDto {
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  service: string;

  @Transform(trim)
  @IsString()
  @Length(1, 1000)
  reason: string;
}
