import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Not, Repository } from 'typeorm';
import type { TelemetryIngestDto } from './dto/telemetry-ingest.dto.js';
import { EventTeamTelemetryLap } from './event-team-telemetry-lap.entity.js';
import { EventTeamTelemetryState } from './event-team-telemetry-state.entity.js';
import { type TelemetryListener, TelemetryIngestService } from './telemetry-ingest.service.js';
import { stintChangeStep } from './telemetry-rules.js';

interface StoredSnapshot {
  reporter?: { driving?: boolean };
  session?: { subSessionId?: number; sessionNum?: number };
  status?: { driver?: { custId?: number | null }; pitStops?: { lane?: number; stall?: number }[] };
}

/** Notes when the driver in the car changes or the car is refuelled, so the planner can ask whether to start
 * the next stint (see stintChangeStep). It never changes the plan itself. */
@Injectable()
export class TelemetryStintChangeService implements TelemetryListener, OnModuleInit {
  private readonly logger = new Logger(TelemetryStintChangeService.name);

  constructor(
    private readonly ingest: TelemetryIngestService,
    @InjectRepository(EventTeamTelemetryState) private readonly statesRepository: Repository<EventTeamTelemetryState>,
    @InjectRepository(EventTeamTelemetryLap) private readonly lapsRepository: Repository<EventTeamTelemetryLap>,
  ) {}

  onModuleInit(): void {
    this.ingest.setListener(this);
  }

  /** Whether the car holds more fuel now than on its last lap out on track (pit laps left out); null when
   * either figure is missing or only estimated. */
  private async refuelled(teamId: string, dto: TelemetryIngestDto): Promise<boolean | null> {
    const level = dto.status.fuel.level;
    if (level === null || level === undefined || dto.status.fuel.source !== 'real') return null;
    const lap = await this.lapsRepository.findOne({
      where: {
        eventTeamId: teamId,
        subsessionId: String(dto.session.subSessionId),
        sessionNum: dto.session.sessionNum,
        pitLap: false,
        fuelSource: 'real',
        fuelAtLineLiters: Not(IsNull()),
      },
      order: { lap: 'DESC' },
    });
    return lap ? level > Number(lap.fuelAtLineLiters) + 0.5 : null;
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
    const stop =
      bothDriving && Array.isArray(stopsBefore) && newest && (!previousNewest || previousNewest.lane !== newest.lane || previousNewest.stall !== newest.stall)
        ? newest
        : null;
    const driverChanged = beforeDriver !== null && nowDriver !== null && beforeDriver !== nowDriver;
    // Cheap checks first: most requests are neither a change of driver nor a new stop.
    if (!dto.session.isRace || (!driverChanged && !stop)) return;

    const state = await this.statesRepository.findOne({ where: { eventTeamId: input.teamId } });
    const change = stintChangeStep(state?.stintChange ?? null, {
      now: {
        subSessionId: dto.session.subSessionId,
        sessionNum: dto.session.sessionNum,
        isRace: dto.session.isRace,
        driverCustId: nowDriver,
        sessionTime: dto.session.sessionTime,
      },
      before:
        typeof before?.session?.subSessionId === 'number' && typeof before.session.sessionNum === 'number'
          ? { subSessionId: before.session.subSessionId, sessionNum: before.session.sessionNum, driverCustId: beforeDriver }
          : null,
      stop: stop ? { lane: stop.lane, stall: stop.stall } : null,
      refuelled: stop ? await this.refuelled(input.teamId, dto) : null,
      time: new Date(),
    });
    if (!change) return;
    await this.statesRepository.update({ eventTeamId: input.teamId }, { stintChange: change });
    this.logger.log(`Team ${input.teamId}: ${change.reason === 'refuel' ? 'refuelling stop' : 'driver change'} noted, the planner asks about the next stint`);
  }
}
