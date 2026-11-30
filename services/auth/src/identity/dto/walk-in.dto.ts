import { Transform } from 'class-transformer';
import { IsString, Length, Matches } from 'class-validator';
import { PHONE } from '../../authentication/dto/authentication.dto.js';

/** Body of `POST /auth/walk-in-patients`. */
export class WalkInPatientDto {
  @IsString()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @Length(2, 100)
  name: string;

  @Matches(PHONE, { message: 'must be an Egyptian mobile number like +201000000001' })
  phone: string;
}
