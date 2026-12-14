import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  type OnModuleDestroy,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource, Not, Repository } from 'typeorm';
import { EventStatus } from '../../common/enums/event-status.enum.js';
import { EventTeam } from '../event-team.entity.js';
import { Event } from '../event.entity.js';
import { TeamPlanEventsService } from '../team-plan-events.service.js';
import { TelemetryIngestDto, TelemetryLapDto } from './dto/telemetry-ingest.dto.js';
import { EventTeamTelemetryLap } from './event-team-telemetry-lap.entity.js';
import { EventTeamTelemetryState } from './event-team-telemetry-state.entity.js';
import { decideCar, raceEndStep, RateLimiter, shouldReplaceStatus, Throttle, type RaceEndInput } from './telemetry-rules.js';

/** Same shape as the follow tokens: base64url, 20-64 chars. Checked before the database is touched. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,64}$/;
/** The same answer for every authentication failure, so nothing can be learned from it. */
export const UNAUTHORIZED = 'Invalid telemetry token';
/** Events that take no live data. */
export const CLOSED_STATUSES = new Set<EventStatus>([EventStatus.DRAFT, EventStatus.CANCELLED]);

export interface IngestResult {
  lapsReceived: number;
  lapsSkipped: number;
  /** The team's race is over: this post was ignored (or it showed the finish and was the last one stored). */
  raceOver: boolean;
}

/** Hook for what else should happen when a team's live data arrives (the automatic "Start now"). */
export interface TelemetryListener {
  onTelemetry(input: { eventId: string; teamId: string; dto: TelemetryIngestDto; previousSnapshot: Record<string, unknown> | null }): Promise<void>;
}

/** Receives the live laps and status of a team car from the W2W Overlays desktop app. */
@Injectable()
export class TelemetryIngestService implements OnModuleDestroy {
  private readonly logger = new Logger(TelemetryIngestService.name);
  /** About 5 requests a second per token, with room for a short burst (several team members sending). */
  private readonly limiter = new RateLimiter(5, 10);
  /** Open planner pages hear about new data at most once a second per team. */
  private readonly notices = new Throttle(1000, (key) => {
    const [eventId, teamId] = key.split('|');
    this.planEvents.emit(eventId, teamId, 'telemetry');
  });
  private listener: TelemetryListener | null = null;

  constructor(
    @InjectRepository(EventTeam)
    private readonly teamsRepository: Repository<EventTeam>,
    @InjectRepository(Event)
    private readonly eventsRepository: Repository<Event>,
    private readonly dataSource: DataSource,
    private readonly planEvents: TeamPlanEventsService,
  ) {}

  setListener(listener: TelemetryListener): void {
    this.listener = listener;
  }

  onModuleDestroy(): void {
    this.notices.clear();
  }

  async ingest(authorization: string | undefined, body: unknown): Promise<IngestResult> {
    const token = bearerToken(authorization);
    if (!token || !TOKEN_PATTERN.test(token)) throw new UnauthorizedException(UNAUTHORIZED);
    if (!this.limiter.take(token)) throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);

    const team = await this.teamsRepository.findOne({ where: { telemetryToken: token }, select: { id: true, eventId: true } });
    if (!team) throw new UnauthorizedException(UNAUTHORIZED);
    const event = await this.eventsRepository.findOne({ where: { id: team.eventId }, select: { id: true, status: true } });
    if (!event || CLOSED_STATUSES.has(event.status)) throw new ForbiddenException('This event does not take live data');

    const dto = plainToInstance(TelemetryIngestDto, body ?? {});
    const errors = await validate(dto, { whitelist: true });
    if (errors.length > 0) {
      throw new BadRequestException(errors.flatMap((e) => flattenErrors(e.property, e)).slice(0, 20));
    }

    // Each lap on its own: a lap that fails is skipped, so one odd value can't block the app's queue forever
    // (it resends the same laps until it gets a 2xx).
    const laps: TelemetryLapDto[] = [];
    let lapsSkipped = 0;
    const seen = new Set<string>();
    for (const raw of dto.laps) {
      const lap = plainToInstance(TelemetryLapDto, raw ?? {});
      const key = `${lap.subSessionId}|${lap.sessionNum}|${lap.lap}`;
      if ((await validate(lap, { whitelist: true })).length > 0 || seen.has(key)) {
        lapsSkipped += 1;
        continue;
      }
      seen.add(key);
      laps.push(lap);
    }

    const stored = await this.store(team.id, dto, laps);
    // Still a 2xx: the app drops what it sent and keeps going, nothing is stored or started any more.
    if (stored.ignored) return { lapsReceived: 0, lapsSkipped: lapsSkipped + laps.length, raceOver: true };
    const previousSnapshot = stored.previousSnapshot;
    this.notices.call(`${team.eventId}|${team.id}`);
    if (stored.finished) {
      this.logger.log(`The race of team ${team.id} is over: its live data is ignored from now on`);
    } else if (this.listener) {
      // Never fails the ingest: the data is stored, the app must get its 2xx.
      await this.listener
        .onTelemetry({ eventId: team.eventId, teamId: team.id, dto, previousSnapshot })
        .catch((err: unknown) => this.logger.warn(`Telemetry listener failed: ${err instanceof Error ? err.message : String(err)}`));
    }
    return { lapsReceived: laps.length, lapsSkipped, raceOver: stored.finished };
  }

  /** Checks the car, stores the laps and the status in one transaction. Returns the status that was stored
   * before (for the listener), or that the post was ignored because the race is over. */
  private async store(
    teamId: string,
    dto: TelemetryIngestDto,
    laps: TelemetryLapDto[],
  ): Promise<{ ignored: boolean; finished: boolean; previousSnapshot: Record<string, unknown> | null }> {
    return this.dataSource.transaction(async (manager) => {
      const stateRepo = manager.getRepository(EventTeamTelemetryState);
      const state = await stateRepo.findOne({ where: { eventTeamId: teamId }, lock: { mode: 'pessimistic_write' } });
      const now = new Date();

      const raceEnd = raceEndStep(
        state?.raceEnd ?? null,
        {
          subSessionId: dto.session.subSessionId,
          sessionNum: dto.session.sessionNum,
          isRace: dto.session.isRace,
          sessionTime: dto.session.sessionTime,
          timeRemain: dto.session.timeRemain ?? null,
          lapsTotal: dto.session.lapsTotal ?? null,
          lap: dto.status.lap,
          bestLapTime: dto.status.bestLapTime ?? null,
          lastLapTime: dto.status.lastLapTime ?? null,
          previous: (state?.snapshot as { session?: RaceEndInput['previous'] } | null | undefined)?.session ?? null,
        },
        now,
      );
      if (raceEnd.ignore) return { ignored: true, finished: true, previousSnapshot: state?.snapshot ?? null };
      const finished = Boolean(raceEnd.next?.finishedAt) && raceEnd.next?.finishedAt !== state?.raceEnd?.finishedAt;

      const anchor =
        state && state.carSubsessionId !== null && state.carIdx !== null
          ? { subSessionId: Number(state.carSubsessionId), carIdx: state.carIdx, setByDriver: state.carSetByDriver }
          : null;
      const decision = decideCar(anchor, { subSessionId: dto.session.subSessionId, carIdx: dto.car.carIdx, driving: dto.reporter.driving });
      if (decision === 'reject') {
        const number = (state?.snapshot as { car?: { number?: string } } | undefined)?.car?.number;
        throw new ForbiddenException(
          `This team's live data in this race comes from car ${number ? '#' + number : 'another car'}; this app is in a different car. Check that it uses this team's token.`,
        );
      }
      if (decision === 'reanchor') {
        // The driver of the team is in this car: what was stored about the other car is not the team's.
        await manager.getRepository(EventTeamTelemetryLap).delete({
          eventTeamId: teamId,
          subsessionId: String(dto.session.subSessionId),
          carIdx: Not(dto.car.carIdx),
        });
      }
      const carSetByDriver = decision === 'accept' ? (anchor?.setByDriver ?? false) || dto.reporter.driving : dto.reporter.driving;

      if (laps.length > 0) await this.upsertLaps(manager, teamId, dto, laps);

      const { laps: _laps, ...snapshot } = dto;
      const replaceStatus = shouldReplaceStatus(
        state ? { reporterDriving: state.reporterDriving, reporterCustId: state.reporterCustId, receivedAt: state.receivedAt } : null,
        { reporterDriving: dto.reporter.driving, reporterCustId: dto.reporter.custId ?? null },
        now,
      );
      await stateRepo.upsert(
        stateRepo.create({
          eventTeamId: teamId,
          ...(replaceStatus || !state
            ? {
                snapshot: JSON.parse(JSON.stringify(snapshot)) as Record<string, unknown>,
                reporterCustId: dto.reporter.custId ?? null,
                reporterDriving: dto.reporter.driving,
                receivedAt: now,
              }
            : { snapshot: state.snapshot, reporterCustId: state.reporterCustId, reporterDriving: state.reporterDriving, receivedAt: state.receivedAt }),
          carSubsessionId: String(dto.session.subSessionId),
          carIdx: dto.car.carIdx,
          carSetByDriver,
          raceEnd: raceEnd.next,
        }) as Parameters<typeof stateRepo.upsert>[0],
        ['eventTeamId'],
      );
      return { ignored: false, finished, previousSnapshot: state?.snapshot ?? null };
    });
  }

  /** Insert new laps; an existing lap is only replaced by a copy from a driving reporter when the stored copy
   * came from someone watching (shouldReplaceLap, done in SQL so concurrent senders can't race). */
  private async upsertLaps(manager: DataSource['manager'], teamId: string, dto: TelemetryIngestDto, laps: TelemetryLapDto[]): Promise<void> {
    const columns = [
      'event_team_id',
      'subsession_id',
      'session_num',
      'lap',
      'car_idx',
      'lap_time_seconds',
      'pit_lap',
      'driver_cust_id',
      'driver_name',
      'fuel_at_line_liters',
      'fuel_source',
      'position',
      'class_position',
      'session_time_seconds',
      'reporter_cust_id',
      'reporter_driving',
    ];
    const params: unknown[] = [];
    const rows = laps.map((lap) => {
      const values = [
        teamId,
        lap.subSessionId,
        lap.sessionNum,
        lap.lap,
        dto.car.carIdx,
        lap.lapTime ?? null,
        lap.pitLap,
        lap.driver.custId ?? null,
        lap.driver.name,
        lap.fuelAtLine ?? null,
        lap.fuelSource ?? null,
        lap.position,
        lap.classPosition,
        lap.sessionTime,
        dto.reporter.custId ?? null,
        dto.reporter.driving,
      ];
      const placeholders = values.map((value) => {
        params.push(value);
        return `$${params.length}`;
      });
      return `(${placeholders.join(', ')})`;
    });
    const updates = columns
      .filter((c) => !['event_team_id', 'subsession_id', 'session_num', 'lap'].includes(c))
      .map((c) => `${c} = EXCLUDED.${c}`)
      .join(', ');
    await manager.query(
      `INSERT INTO event_team_telemetry_laps (${columns.join(', ')}) VALUES ${rows.join(', ')}
       ON CONFLICT (event_team_id, subsession_id, session_num, lap) DO UPDATE SET ${updates}, received_at = now()
       WHERE event_team_telemetry_laps.reporter_driving = false AND EXCLUDED.reporter_driving = true`,
      params,
    );
  }
}

export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function flattenErrors(path: string, error: { constraints?: Record<string, string>; children?: { property: string; constraints?: Record<string, string>; children?: unknown[] }[] }): string[] {
  const own = Object.values(error.constraints ?? {}).map((message) => `${path}: ${message}`);
  const children = (error.children ?? []).flatMap((child) => flattenErrors(`${path}.${child.property}`, child as never));
  return [...own, ...children];
}
