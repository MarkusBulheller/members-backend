import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** The body the W2W Overlays desktop app sends (version 1; see the overlay project's docs/live-feed.md).
 * Nullable fields use @IsOptional (which also lets null through). Unknown extra fields are allowed and
 * dropped, so a newer app version doesn't break the ingest. */

const FUEL_SOURCES = ['real', 'estimated'];

export class TelemetryDriverDto {
  @IsString()
  @MaxLength(100)
  name: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  custId: number | null;
}

export class TelemetrySessionDto {
  @IsInt()
  @Min(0)
  sessionId: number;

  @IsInt()
  @Min(0)
  subSessionId: number;

  @IsInt()
  @Min(0)
  @Max(20)
  sessionNum: number;

  @IsString()
  @MaxLength(50)
  type: string;

  @IsBoolean()
  isRace: boolean;

  @IsString()
  @MaxLength(200)
  trackName: string;

  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  sessionTime: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  timeRemain: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  lapsTotal: number | null;
}

export class TelemetryCarDto {
  @IsInt()
  @Min(0)
  @Max(200)
  carIdx: number;

  @IsString()
  @MaxLength(10)
  number: string;

  @IsString()
  @MaxLength(100)
  carName: string;

  @IsString()
  @MaxLength(100)
  className: string;

  @IsString()
  @MaxLength(100)
  teamName: string;
}

export class TelemetryReporterDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  custId: number | null;

  @IsBoolean()
  driving: boolean;
}

export class TelemetryStintDto {
  @IsInt()
  @Min(0)
  @Max(1000)
  number: number;

  @IsInt()
  @Min(0)
  @Max(2000)
  laps: number;
}

export class TelemetryFuelDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  level: number | null;

  @IsOptional()
  @IsIn(FUEL_SOURCES)
  source: 'real' | 'estimated' | null;

  @IsNumber()
  @Min(0)
  @Max(1000)
  capacity: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  avgPerLap: number | null;

  /** Litres of the last lap and of the most a lap has taken (overlay 1.1.1 on); older apps leave them out. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  lastPerLap?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  maxPerLap?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000)
  lapsOfFuel: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000)
  lapsToGo: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000)
  raceLapsEstimate: number | null;
}

export class TelemetryPitStopDto {
  @IsNumber()
  @Min(0)
  @Max(3600)
  lane: number;

  @IsNumber()
  @Min(0)
  @Max(3600)
  stall: number;
}

export class TelemetryStatusDto {
  @ValidateNested()
  @Type(() => TelemetryDriverDto)
  driver: TelemetryDriverDto;

  @IsInt()
  @Min(1)
  @Max(2000)
  lap: number;

  @IsNumber()
  @Min(0)
  @Max(1)
  lapPct: number;

  @IsBoolean()
  onPitRoad: boolean;

  @IsInt()
  @Min(0)
  @Max(200)
  position: number;

  @IsInt()
  @Min(0)
  @Max(200)
  classPosition: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(36000)
  lastLapTime: number | null;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(36000)
  bestLapTime: number | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => TelemetryStintDto)
  stint: TelemetryStintDto | null;

  @ValidateNested()
  @Type(() => TelemetryFuelDto)
  fuel: TelemetryFuelDto;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TelemetryPitStopDto)
  pitStops: TelemetryPitStopDto[];
}

export class TelemetryLapDto {
  @IsInt()
  @Min(0)
  subSessionId: number;

  @IsInt()
  @Min(0)
  @Max(20)
  sessionNum: number;

  @IsInt()
  @Min(1)
  @Max(2000)
  lap: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(36000)
  lapTime: number | null;

  @IsBoolean()
  pitLap: boolean;

  @ValidateNested()
  @Type(() => TelemetryDriverDto)
  driver: TelemetryDriverDto;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  fuelAtLine: number | null;

  @IsOptional()
  @IsIn(FUEL_SOURCES)
  fuelSource: 'real' | 'estimated' | null;

  @IsInt()
  @Min(0)
  @Max(200)
  position: number;

  @IsInt()
  @Min(0)
  @Max(200)
  classPosition: number;

  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  sessionTime: number;
}

export class TelemetryIngestDto {
  @IsIn([1])
  version: number;

  @IsString()
  @MaxLength(40)
  sentAt: string;

  @ValidateNested()
  @Type(() => TelemetrySessionDto)
  session: TelemetrySessionDto;

  @ValidateNested()
  @Type(() => TelemetryCarDto)
  car: TelemetryCarDto;

  @ValidateNested()
  @Type(() => TelemetryReporterDto)
  reporter: TelemetryReporterDto;

  @ValidateNested()
  @Type(() => TelemetryStatusDto)
  status: TelemetryStatusDto;

  /** Checked one by one by the ingest (see TelemetryIngestService): a lap that fails is skipped, the rest is stored. */
  @IsArray()
  @ArrayMaxSize(100)
  laps: unknown[];
}
