import { ArrayMaxSize, IsArray, IsInt, Min } from 'class-validator';

/** The iRacing cars (car ids) and tracks (track ids, every layout of a whole track) a member ticks as owned. */
export class UpdateOwnedContentDto {
  @IsArray()
  @ArrayMaxSize(2000)
  @IsInt({ each: true })
  @Min(1, { each: true })
  iracingCarIds: number[];

  @IsArray()
  @ArrayMaxSize(5000)
  @IsInt({ each: true })
  @Min(1, { each: true })
  iracingTrackIds: number[];
}
