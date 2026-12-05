import { IsBoolean } from 'class-validator';

export class SetRaffleWinnerClaimedDto {
  @IsBoolean()
  claimed: boolean;
}
