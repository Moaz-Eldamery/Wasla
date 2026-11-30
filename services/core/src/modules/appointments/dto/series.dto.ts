import { Transform } from 'class-transformer';
import { IsInt, IsString, Length, Max, Min } from 'class-validator';

/** Body of `POST /appointments/{appointmentId}/series` (KAN-60). */
export class SeriesDto {
  /** A visit every this many weeks after the visit it starts from. */
  @IsInt()
  @Min(1)
  @Max(52)
  everyWeeks: number;

  /** How many visits to book. */
  @IsInt()
  @Min(2)
  @Max(12)
  visits: number;
}

/** Body of `POST /series/{seriesId}/cancel`: the patient sees the reason on each cancelled visit. */
export class CancelSeriesDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(1, 300)
  reason: string;
}
