import { Body, Controller, Get, Param, ParseUUIDPipe, Put, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { User } from '../users/user.entity.js';
import { UpdateOwnedContentDto } from './dto/update-owned-content.dto.js';
import { OwnedContentService } from './owned-content.service.js';

/** Which iRacing cars and tracks members own. Each member sees and edits their own; the event view, the counts
 * and the owners of one car or track are for admins and team leads (checked in the service). */
@Controller('owned-content')
@UseGuards(JwtAuthGuard)
export class OwnedContentController {
  constructor(private readonly service: OwnedContentService) {}

  @Get('me')
  mine(@CurrentUser() user: User) {
    return this.service.mine(user.id);
  }

  @Put('me')
  setMine(@CurrentUser() user: User, @Body() dto: UpdateOwnedContentDto) {
    return this.service.setMine(user.id, { iracingCarIds: dto.iracingCarIds, iracingTrackIds: dto.iracingTrackIds });
  }

  /** Everyone signed up for the event (admins and its team leads), or just the viewer. */
  @Get('events/:eventId')
  forEvent(@Param('eventId', ParseUUIDPipe) eventId: string, @CurrentUser() user: User) {
    return this.service.forEvent(eventId, user);
  }

  @Get('counts')
  counts(@CurrentUser() user: User) {
    return this.service.counts(user);
  }

  @Get('cars/:id/owners')
  carOwners(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.service.owners('car', id, user);
  }

  @Get('tracks/:id/owners')
  trackOwners(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: User) {
    return this.service.owners('track', id, user);
  }
}
