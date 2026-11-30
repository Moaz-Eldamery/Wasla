import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** Body of `PUT /appointments/{appointmentId}/follow-up`. */
export class FollowUpDto {
  /** Come back in about this many weeks. */
  @IsInt()
  @Min(1)
  @Max(52)
  weeks: number;

  /** Shown to the patient with the request. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
