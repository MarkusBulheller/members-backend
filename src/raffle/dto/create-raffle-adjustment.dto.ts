import { IsDateString, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, NotEquals } from 'class-validator';

export class CreateRaffleAdjustmentDto {
  @IsUUID()
  driverProfileId: string;

  /** Entries added (positive) or removed (negative). */
  @IsInt()
  @Min(-100)
  @Max(100)
  @NotEquals(0)
  delta: number;

  @IsString()
  @MinLength(1)
  @MaxLength(300)
  reason: string;

  /** Which draws it counts for: those whose cutoff is after this date. Defaults to now. */
  @IsOptional()
  @IsDateString()
  effectiveAt?: string;
}
