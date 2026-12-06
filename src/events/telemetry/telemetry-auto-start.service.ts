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
  status?: { driver?: { custId?: number | null }; pitStops?: { lane?: number; stall?: number }[] };
}

/** The automatic "Start now": in race mode, when the driver in the car changes, or the same driver comes out of
 * a timed stop, the next stint is marked as started (exactly like pressing Start now; pressing it again undoes
 * it). If the driver in the car is not the one planned for that stint, the plan gets the driver who is. */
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
    // A stop timed since the last status: exactly one more than before (a reporter that restarted, or another
    // reporter's list, would not match).
    const stopsBefore = before?.status?.pitStops;
    const stopsNow = dto.status.pitStops ?? [];
    const lastStop = Array.isArray(stopsBefore) && stopsNow.length === stopsBefore.length + 1 ? stopsNow[stopsNow.length - 1] : null;
    const driverChanged = beforeDriver !== null && nowDriver !== null && beforeDriver !== nowDriver;
    // Cheap checks first: most requests are neither a change of driver nor a new stop.
    if (!dto.session.isRace || nowDriver === null || (!driverChanged && !lastStop)) return;

    const team = await this.teamsRepository.findOne({ where: { id: input.teamId }, select: { id: true, raceMode: true } });
    if (!team?.raceMode) return;
    const stints = await this.stintsRepository.find({ where: { eventTeamId: input.teamId }, order: { order: 'ASC' } });
    const profile = await this.profilesRepository.findOne({ where: { iracingCustomerId: String(nowDriver) }, select: { id: true, userId: true } });

    const start = autoStartStint({
      raceMode: team.raceMode,
      now: { subSessionId: dto.session.subSessionId, sessionNum: dto.session.sessionNum, isRace: dto.session.isRace, driverCustId: nowDriver },
      before:
        typeof before?.session?.subSessionId === 'number' && typeof before.session.sessionNum === 'number'
          ? { subSessionId: before.session.subSessionId, sessionNum: before.session.sessionNum, driverCustId: beforeDriver }
          : null,
      stop: lastStop ? { lane: lastStop.lane, stall: lastStop.stall } : null,
      nowMs: Date.now(),
      stints: stints.map((s) => ({
        id: s.id,
        driverUserId: s.driverUserId,
        started: s.actualStartAt !== null,
        startedAtMs: s.actualStartAt ? new Date(s.actualStartAt).getTime() : null,
      })),
      userIdOfDriver: profile?.userId ?? null,
    });
    if (!start) return;
    if (start.setDriverUserId) {
      await this.stintsService.update(input.eventId, input.teamId, start.stintId, { driverUserId: start.setDriverUserId });
    }
    // restart = always "now", never a toggle that could clear it.
    await this.stintsService.toggleStartNow(input.eventId, input.teamId, start.stintId, undefined, true);
    this.logger.log(`Started the next stint of team ${input.teamId} automatically (${driverChanged ? 'driver change' : 'stop'})`);
  }
}
