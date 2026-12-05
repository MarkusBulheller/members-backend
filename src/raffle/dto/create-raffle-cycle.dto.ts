import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateRaffleCycleDto {
  /** e.g. "2027". */
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name: string;

  @IsDateString()
  startsAt: string;

  @IsDateString()
  endsAt: string;

  /** When each season ends, in order: S1, S2, ... The last one gets the yearly draw, the others
   * quarterly draws. Omitted = four equal seasons. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @IsDateString({}, { each: true })
  seasonEnds?: string[];
}
