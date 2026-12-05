import { IsBoolean, IsOptional } from 'class-validator';

export class UpdateTelemetryLinkDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsBoolean()
  regenerate?: boolean;
}
