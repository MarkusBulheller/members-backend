import { IsBoolean, IsOptional } from 'class-validator';

export class RunRaffleDrawDto {
  /** Allows drawing before the cutoff date has passed (the pool is then what was earned so far). */
  @IsOptional()
  @IsBoolean()
  early?: boolean;
}
