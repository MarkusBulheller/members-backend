import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Car } from '../cars/car.entity.js';
import { DriverProfile } from '../drivers/driver-profile.entity.js';
import { EventSignup } from '../events/event-signup.entity.js';
import { EventTeamLead } from '../events/event-team-lead.entity.js';
import { EventTeam } from '../events/event-team.entity.js';
import { Event } from '../events/event.entity.js';
import { IracingCar } from '../iracing/iracing-car.entity.js';
import { IracingTrack } from '../iracing/iracing-track.entity.js';
import { Track } from '../tracks/track.entity.js';
import { User } from '../users/user.entity.js';
import { OwnedContentController } from './owned-content.controller.js';
import { OwnedContentService } from './owned-content.service.js';

@Module({
  imports: [TypeOrmModule.forFeature([DriverProfile, Car, Track, IracingCar, IracingTrack, Event, EventTeam, EventSignup, EventTeamLead, User])],
  controllers: [OwnedContentController],
  providers: [OwnedContentService],
  exports: [OwnedContentService],
})
export class OwnedContentModule {}
