import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { PHONE } from '../../authentication/dto/authentication.dto.js';

/** Body of `PATCH /auth/profile`. Emergency-contact fields are updated as a pair. */
export class UpdatePatientProfileDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 100)
  name?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  emergencyContactName?: string | null;

  @IsOptional()
  @Matches(PHONE, { message: 'must be an Egyptian mobile number like +201000000001' })
  emergencyContactPhone?: string | null;
}

/** Body of `POST /auth/phone-change`. */
export class ChangePatientPhoneDto {
  @Matches(PHONE, { message: 'must be an Egyptian mobile number like +201000000001' })
  phone: string;
}

/** Body of `POST /auth/phone-change/verify`. */
export class VerifyPatientPhoneChangeDto {
  @Matches(/^[0-9]{6}$/, { message: 'must be 6 digits' })
  code: string;
}
