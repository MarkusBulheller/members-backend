import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EventTeam } from '../event-team.entity.js';
import { generateFollowToken } from '../follow/follow-link.service.js';

export interface TelemetryLink {
  enabled: boolean;
  /** Shown again for copying, like the follow link's token. It only lets the holder send live data for this
   * one team. */
  token: string | null;
}

/** The team's live telemetry token: created, regenerated or switched off by admins and the team's leads. */
@Injectable()
export class TelemetryLinkService {
  constructor(
    @InjectRepository(EventTeam)
    private readonly teamsRepository: Repository<EventTeam>,
  ) {}

  async get(eventId: string, teamId: string): Promise<TelemetryLink> {
    return toLink((await this.load(eventId, teamId)).telemetryToken);
  }

  /** enabled false = switch off (the token stops working on the next request); regenerate, or enabled on a
   * team without a token = a new token. */
  async update(eventId: string, teamId: string, change: { enabled?: boolean; regenerate?: boolean }): Promise<TelemetryLink> {
    const team = await this.load(eventId, teamId);
    const current = team.telemetryToken ?? null;
    let token = current;
    if (change.enabled === false) token = null;
    else if (change.regenerate === true || (change.enabled === true && current === null)) token = generateFollowToken();
    if (token !== current) await this.teamsRepository.update({ id: teamId, eventId }, { telemetryToken: token });
    return toLink(token);
  }

  private async load(eventId: string, teamId: string): Promise<EventTeam> {
    const team = await this.teamsRepository.findOne({
      where: { id: teamId, eventId },
      select: { id: true, eventId: true, telemetryToken: true },
    });
    if (!team) throw new NotFoundException('Team not found');
    return team;
  }
}

const toLink = (token: string | null | undefined): TelemetryLink => ({ enabled: Boolean(token), token: token ?? null });
