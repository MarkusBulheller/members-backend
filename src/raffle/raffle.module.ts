import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DriverProfile } from '../drivers/driver-profile.entity.js';
import { RaceResultDriverStint } from '../race-results/race-result-driver-stint.entity.js';
import { RaffleAdjustment } from './raffle-adjustment.entity.js';
import { RaffleCycle } from './raffle-cycle.entity.js';
import { RaffleDraw } from './raffle-draw.entity.js';
import { RaffleWinner } from './raffle-winner.entity.js';
import { RaffleController } from './raffle.controller.js';
import { RaffleService } from './raffle.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([RaffleCycle, RaffleDraw, RaffleWinner, RaffleAdjustment, RaceResultDriverStint, DriverProfile]),
  ],
  controllers: [RaffleController],
  providers: [RaffleService],
})
export class RaffleModule {}
