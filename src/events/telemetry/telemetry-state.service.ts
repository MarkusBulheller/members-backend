import { ForbiddenException, HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EventTeam } from '../event-team.entity.js';
import { Event } from '../event.entity.js';
import { EventTeamTelemetryState } from './event-team-telemetry-state.entity.js';
import { bearerToken, CLOSED_STATUSES, TOKEN_PATTERN, UNAUTHORIZED } from './telemetry-ingest.service.js';
import { type OverlayState, overlayState, RateLimiter } from './telemetry-rules.js';

/** The latest status of a team's car for a teammate's W2W Overlays app (its fuel calculator wants the driver's
 * real fuel). Same token, same lookup and same failures as the ingest; read access to this one status only. */
@Injectable()
export class TelemetryStateService {
  /** Its own bucket per token: one token is shared by every teammate's app, each asking every 5 seconds. */
  private readonly limiter = new RateLimiter(5, 10);

  constructor(
    @InjectRepository(EventTeam) private readonly teamsRepository: Repository<EventTeam>,
    @InjectRepository(Event) private readonly eventsRepository: Repository<Event>,
    @InjectRepository(EventTeamTelemetryState) private readonly statesRepository: Repository<EventTeamTelemetryState>,
  ) {}

  /** The status the overlay may read, or null (no answer body: nothing yet, not from the driver, or too old). */
  async read(authorization: string | undefined): Promise<OverlayState | null> {
    const token = bearerToken(authorization);
    if (!token || !TOKEN_PATTERN.test(token)) throw new UnauthorizedException(UNAUTHORIZED);
    if (!this.limiter.take(token)) throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);

    const team = await this.teamsRepository.findOne({ where: { telemetryToken: token }, select: { id: true, eventId: true } });
    if (!team) throw new UnauthorizedException(UNAUTHORIZED);
    const event = await this.eventsRepository.findOne({ where: { id: team.eventId }, select: { id: true, status: true } });
    if (!event || CLOSED_STATUSES.has(event.status)) throw new ForbiddenException('This event does not take live data');

    const stored = await this.statesRepository.findOne({
      where: { eventTeamId: team.id },
      select: { eventTeamId: true, snapshot: true, receivedAt: true, reporterDriving: true },
    });
    return overlayState(stored, Date.now());
  }
}
