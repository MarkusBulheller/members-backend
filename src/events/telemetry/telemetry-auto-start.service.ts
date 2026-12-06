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
  reporter?: { driving?: boolean };
  session?: { subSessionId?: number; sessionNum?: number };
  status?: { driver?: { custId?: number | null }; pitStops?: { lane?: number; stall?: number }[] };
}

/** The automatic "Start now": in race mode, when the driver in the car changes, or the same driver comes out of
 * a timed stop, the next stint is marked as started (exactly like pressing Start now). When the same driver stays
 * in and the next stint is someone else's, the running stint is started over if the stop is in its first minutes,
 * and otherwise a stint for him is added after it. If another driver than planned gets in, the plan gets the driver
 * who did. The plan page then recalculates the stints still to come from that new start (with the live numbers,
 * when they are on). */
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
    // A stop timed since the last status: the newest one in the list is a different one than before. (The app
    // keeps only the latest stops of the whole field, so the list can stay as long when a stop is added: compare
    // the newest entry, not the length.) Only the driver's own app times its stops: a watcher's list is another
    // list, so a switch of reporter must not count.
    const stopsBefore = before?.status?.pitStops;
    const newest = dto.status.pitStops?.at(-1);
    const previousNewest = Array.isArray(stopsBefore) ? stopsBefore.at(-1) : undefined;
    const bothDriving = dto.reporter.driving && before?.reporter?.driving === true;
    const lastStop =
      bothDriving && Array.isArray(stopsBefore) && newest && (!previousNewest || previousNewest.lane !== newest.lane || previousNewest.stall !== newest.stall)
        ? newest
        : null;
    const driverChanged = beforeDriver !== null && nowDriver !== null && beforeDriver !== nowDriver;
    // Cheap checks first: most requests are neither a change of driver nor a new stop.
    if (!dto.session.isRace || nowDriver === null || (!driverChanged && !lastStop)) return;

    const team = await this.teamsRepository.findOne({ where: { id: input.teamId }, select: { id: true, raceMode: true } });
    const what = driverChanged ? 'a driver change' : 'a stop';
    if (!team?.raceMode) {
      this.logger.log(`No automatic stint start for team ${input.teamId} after ${what}: race mode is off`);
      return;
    }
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
    if (!start) {
      const started = stints.filter((s) => s.actualStartAt !== null).length;
      this.logger.log(
        `No automatic stint start for team ${input.teamId} after ${what}: driver on the roster ${profile?.userId ? 'yes' : 'NO'}, ` +
          `${started} of ${stints.length} stints started, same session as before ${before?.session?.subSessionId === dto.session.subSessionId && before?.session?.sessionNum === dto.session.sessionNum ? 'yes' : 'no'}` +
          (lastStop ? `, stall ${lastStop.stall}s` : ''),
      );
      return;
    }
    let target = start.stintId;
    if (start.action === 'insert') {
      // The driver does another tank: a stint for him goes right after the running one (same tyre work and
      // length as that one), the stints behind it move back.
      const running = stints.find((s) => s.id === start.stintId);
      const created = await this.stintsService.create(input.eventId, input.teamId, {
        driverUserId: start.setDriverUserId,
        durationMinutes: running?.durationMinutes != null ? Number(running.durationMinutes) : null,
        ...(running?.tyresChanged != null ? { tyresChanged: running.tyresChanged } : {}),
      });
      await this.stintsService.moveTo(input.eventId, input.teamId, created.id, stints.findIndex((s) => s.id === start.stintId) + 1);
      target = created.id;
    } else if (start.setDriverUserId) {
      await this.stintsService.update(input.eventId, input.teamId, start.stintId, { driverUserId: start.setDriverUserId });
    }
    // restart = always "now", never a toggle that could clear it.
    await this.stintsService.toggleStartNow(input.eventId, input.teamId, target, undefined, true);
    const did = start.action === 'insert' ? 'Added a stint after the running one and started it' : start.action === 'restart' ? 'Restarted the running stint' : 'Started the next stint';
    this.logger.log(`${did} of team ${input.teamId} automatically (${driverChanged ? 'driver change' : 'stop'})`);
  }
}
