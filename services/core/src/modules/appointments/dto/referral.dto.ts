import { Transform } from 'class-transformer';
import { IsString, IsUUID, Length } from 'class-validator';

/** Body of `POST /appointments/{appointmentId}/referrals` (KAN-58). */
export class ReferralDto {
  /** The clinical department the patient is referred to. */
  @IsUUID()
  departmentId: string;

  /** Why: the receiving doctor sees it; receptionists don't. */
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 500)
  reason: string;
}

/** Body of `POST /referrals/{referralId}/book`. */
export class BookReferralDto {
  @IsUUID()
  slotId: string;
}
