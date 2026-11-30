import { Transform, Type } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, ValidateNested } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

class ExplanationTextDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  en: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  ar: string;
}

/** Body of `POST /tests/{testId}/explanation`: the doctor's own (or edited) text, both languages. */
export class WriteExplanationDto {
  @ValidateNested()
  @Type(() => ExplanationTextDto)
  text: ExplanationTextDto;
}
