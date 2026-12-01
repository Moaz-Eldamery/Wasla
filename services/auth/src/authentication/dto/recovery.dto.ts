import { IsString, Length, Matches } from 'class-validator';
import { PHONE } from './authentication.dto.js';

export class RecoveryPhoneDto {
  @Matches(PHONE)
  phone: string;
}

export class ConfirmPhoneChangeDto extends RecoveryPhoneDto {
  @Matches(/^[0-9]{6}$/)
  code: string;
}

export class ResetPasswordDto extends ConfirmPhoneChangeDto {
  @IsString()
  @Length(8, 128)
  password: string;
}
