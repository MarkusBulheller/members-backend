import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DriverProfile } from '../../drivers/driver-profile.entity.js';
import { EventTeamStint } from '../event-team-stint.entity.js';
import { EventTeamStintsService } from '../event-team-stints.service.js';
import { EventTeam } from '../event-team.entity.js';
import type { TelemetryIngestDto } from './dto/telemetry-ingest.dto.js';
import { type TelemetryListener, TelemetryIngestService } from './telemetry-ingest.service.js';
import { autoStartStint } from './telemetry-rules.js';

interface StoredSnapshot {
  session?: { subSessionId?: number; sessionNum?: number };
  status?: { driver?: { custId?: number | null } };
}

/** The automatic "Start now": in race mode, when the driver in the car changes to the one planned for the next
 * stint, that stint is marked as started (exactly like pressing Start now; pressing it again undoes it). */
@Injectable()
export class TelemetryAutoStartService implements TelemetryListener, OnModuleInit {
  private readonly logger = new Logger(TelemetryAutoStartService.name);

  constructor(
    private readonly ingest: TelemetryIngestService,
    private readonly stintsService: EventTeamStintsService,
    @InjectRepository(EventTeam) private readonly teamsRepository: Repository<EventTeam>,
    @InjectRepository(EventTeamStint) private readonly stintsRepository: Repository<EventTeamStint>,
    @InjectRepository(DriverProfile) private readonly profilesRepository: Repository<DriverProfile>,
  ) {}

  onModuleInit(): void {
    this.ingest.setListener(this);
  }

  async onTelemetry(input: { eventId: string; teamId: string; dto: TelemetryIngestDto; previousSnapshot: Record<string, unknown> | null }): Promise<void> {
    const { dto } = input;
    const before = input.previousSnapshot as StoredSnapshot | null;
    const beforeDriver = before?.status?.driver?.custId ?? null;
    const nowDriver = dto.status.driver.custId ?? null;
    // Cheap checks first: most requests are no change of driver at all.
    if (!dto.session.isRace || nowDriver === null || beforeDriver === null || beforeDriver === nowDriver) return;

    const team = await this.teamsRepository.findOne({ where: { id: input.teamId }, select: { id: true, raceMode: true } });
    if (!team?.raceMode) return;
    const stints = await this.stintsRepository.find({ where: { eventTeamId: input.teamId }, order: { order: 'ASC' } });
    const profile = await this.profilesRepository.findOne({ where: { iracingCustomerId: String(nowDriver) }, select: { id: true, userId: true } });

    const stintId = autoStartStint({
      raceMode: team.raceMode,
      now: { subSessionId: dto.session.subSessionId, sessionNum: dto.session.sessionNum, isRace: dto.session.isRace, driverCustId: nowDriver },
      before:
        typeof before?.session?.subSessionId === 'number' && typeof before.session.sessionNum === 'number'
          ? { subSessionId: before.session.subSessionId, sessionNum: before.session.sessionNum, driverCustId: beforeDriver }
          : null,
      stints: stints.map((s) => ({ id: s.id, driverUserId: s.driverUserId, started: s.actualStartAt !== null })),
      userIdOfDriver: profile?.userId ?? null,
    });
    if (!stintId) return;
    // restart = always "now", never a toggle that could clear it.
    await this.stintsService.toggleStartNow(input.eventId, input.teamId, stintId, undefined, true);
    this.logger.log(`Started the next stint of team ${input.teamId} automatically (driver change)`);
  }
}
