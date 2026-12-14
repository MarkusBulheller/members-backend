import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { EventStatus } from '../../common/enums/event-status.enum.js';
import { Role } from '../../common/enums/role.enum.js';
import { DriverProfile } from '../../drivers/driver-profile.entity.js';
import type { User } from '../../users/user.entity.js';
import { EventTeam } from '../event-team.entity.js';
import { Event } from '../event.entity.js';
import { EventTeamTelemetryLap } from './event-team-telemetry-lap.entity.js';
import { EventTeamTelemetryState } from './event-team-telemetry-state.entity.js';
import { type ActualStint, aggregatePace, deriveStints, type PaceFigures, type TelemetryLapRow } from './telemetry-rules.js';

export interface TelemetryLapView extends TelemetryLapRow {
  position: number;
  classPosition: number;
  reporterDriving: boolean;
}

export interface TelemetryView {
  /** The latest status of the car (the app's body without its laps), or null before any data. */
  state: {
    snapshot: Record<string, unknown>;
    receivedAt: Date;
    ageSeconds: number;
    reporterDriving: boolean;
  } | null;
  /** The session the laps belong to: the race when the latest status is from one, else the latest session. */
  session: { subSessionId: number; sessionNum: number } | null;
  laps: TelemetryLapView[];
  /** The stints actually driven, worked out from the laps; the driver is matched to a member by iRacing id. */
  stints: (ActualStint & { driverUserId: string | null })[];
  /** The last driver change or refuelling stop of this session, until someone says it was no new stint. */
  stintChange: { at: string; reason: 'driver-change' | 'refuel'; driverName: string | null; driverUserId: string | null } | null;
}

export interface TelemetryHistory {
  carId: string | null;
  trackId: string;
  /** Race / practice sessions the figures come from. */
  sessions: number;
  lastAt: Date | null;
  team: PaceFigures;
  drivers: (PaceFigures & { custId: number; userId: string | null; name: string })[];
}

/** What the planner shows of a team's live telemetry. */
@Injectable()
export class TelemetryReadService {
  constructor(
    @InjectRepository(Event) private readonly eventsRepository: Repository<Event>,
    @InjectRepository(EventTeam) private readonly teamsRepository: Repository<EventTeam>,
    @InjectRepository(EventTeamTelemetryLap) private readonly lapsRepository: Repository<EventTeamTelemetryLap>,
    @InjectRepository(EventTeamTelemetryState) private readonly statesRepository: Repository<EventTeamTelemetryState>,
    @InjectRepository(DriverProfile) private readonly profilesRepository: Repository<DriverProfile>,
  ) {}

  /** Same visibility as the team's plan and its live stream: the team must belong to the event, and a draft
   * event is hidden from everyone but admins. */
  async get(eventId: string, teamId: string, viewer: User): Promise<TelemetryView> {
    const event = await this.eventsRepository.findOne({ where: { id: eventId }, select: { id: true, status: true } });
    if (!event || (viewer.role !== Role.ADMIN && event.status === EventStatus.DRAFT)) throw new NotFoundException('Event not found');
    const team = await this.teamsRepository.findOne({ where: { id: teamId, eventId }, select: { id: true } });
    if (!team) throw new NotFoundException('Team not found');

    const state = await this.statesRepository.findOne({ where: { eventTeamId: teamId } });
    const session = await this.pickSession(teamId, state);
    const rows = session
      ? await this.lapsRepository.find({
          where: { eventTeamId: teamId, subsessionId: String(session.subSessionId), sessionNum: session.sessionNum },
          order: { lap: 'ASC' },
        })
      : [];
    const laps = rows.map(toLapView);
    const stints = deriveStints(laps);

    const stored = state?.stintChange ?? null;
    const change = stored && session && stored.subSessionId === session.subSessionId && stored.sessionNum === session.sessionNum ? stored : null;
    const custIds = [...new Set([...stints.map((s) => s.driverCustId), change?.driverCustId ?? null].filter((id): id is number => id !== null))];
    const profiles = custIds.length
      ? await this.profilesRepository.find({ where: { iracingCustomerId: In(custIds.map(String)) }, select: { id: true, userId: true, iracingCustomerId: true } })
      : [];
    const userByCustId = new Map(profiles.map((p) => [p.iracingCustomerId, p.userId]));

    const driver = (state?.snapshot as { status?: { driver?: { custId?: number | null; name?: string } } } | undefined)?.status?.driver;

    return {
      stintChange: change
        ? {
            at: change.at,
            reason: change.reason,
            driverName: driver?.custId === change.driverCustId ? (driver?.name ?? null) : null,
            driverUserId: change.driverCustId !== null ? (userByCustId.get(String(change.driverCustId)) ?? null) : null,
          }
        : null,
      state: state
        ? {
            snapshot: state.snapshot,
            receivedAt: state.receivedAt,
            ageSeconds: Math.max(0, Math.round((Date.now() - state.receivedAt.getTime()) / 100) / 10),
            reporterDriving: state.reporterDriving,
          }
        : null,
      session,
      laps,
      stints: stints.map((s) => ({ ...s, driverUserId: s.driverCustId !== null ? (userByCustId.get(String(s.driverCustId)) ?? null) : null })),
    };
  }

  /** "That was no new stint": the planner stops asking, for everyone. */
  async dismissStintChange(eventId: string, teamId: string): Promise<void> {
    const team = await this.teamsRepository.findOne({ where: { id: teamId, eventId }, select: { id: true } });
    if (!team) throw new NotFoundException('Team not found');
    await this.statesRepository.update({ eventTeamId: teamId }, { stintChange: null });
  }

  /** Pace from every race (and practice) our teams ran with the same car on the same track, from the stored
   * live laps: the whole team, and per driver. For planning the next event with that combination. */
  async history(eventId: string, teamId: string, viewer: User): Promise<TelemetryHistory> {
    const event = await this.eventsRepository.findOne({ where: { id: eventId }, select: { id: true, status: true, trackId: true } });
    if (!event || (viewer.role !== Role.ADMIN && event.status === EventStatus.DRAFT)) throw new NotFoundException('Event not found');
    const team = await this.teamsRepository.findOne({ where: { id: teamId, eventId }, select: { id: true, carId: true } });
    if (!team) throw new NotFoundException('Team not found');
    const empty: TelemetryHistory = { carId: team.carId, trackId: event.trackId, sessions: 0, lastAt: null, team: aggregatePace([]), drivers: [] };
    if (!team.carId) return empty;

    const rows = await this.lapsRepository
      .createQueryBuilder('l')
      .innerJoin(EventTeam, 't', '"t"."id" = "l"."event_team_id"')
      .innerJoin(Event, 'e', '"e"."id" = "t"."event_id"')
      .where('"t"."car_id" = :carId', { carId: team.carId })
      .andWhere('"e"."track_id" = :trackId', { trackId: event.trackId })
      .orderBy('"l"."received_at"', 'ASC')
      .limit(20_000)
      .getMany();
    if (rows.length === 0) return empty;

    // One race (or practice) session of one team at a time: stints never run across sessions.
    const sessions = new Map<string, EventTeamTelemetryLap[]>();
    for (const row of rows) {
      const key = `${row.eventTeamId}|${row.subsessionId}|${row.sessionNum}`;
      const list = sessions.get(key) ?? [];
      list.push(row);
      sessions.set(key, list);
    }
    const stints = [...sessions.values()].flatMap((laps) => deriveStints(laps.map(toLapView)));

    const custIds = [...new Set(stints.map((s) => s.driverCustId).filter((id): id is number => id !== null))];
    const profiles = custIds.length
      ? await this.profilesRepository.find({
          where: { iracingCustomerId: In(custIds.map(String)) },
          select: { id: true, userId: true, iracingCustomerId: true, displayName: true },
        })
      : [];
    const profileByCustId = new Map(profiles.map((p) => [p.iracingCustomerId, p]));
    const byDriver = new Map<number, ActualStint[]>();
    for (const s of stints) {
      if (s.driverCustId === null) continue;
      byDriver.set(s.driverCustId, [...(byDriver.get(s.driverCustId) ?? []), s]);
    }

    return {
      carId: team.carId,
      trackId: event.trackId,
      sessions: sessions.size,
      lastAt: rows[rows.length - 1].receivedAt,
      team: aggregatePace(stints),
      drivers: [...byDriver.entries()]
        .map(([custId, own]) => {
          const profile = profileByCustId.get(String(custId));
          return { custId, userId: profile?.userId ?? null, name: profile?.displayName ?? own[own.length - 1].driverName, ...aggregatePace(own) };
        })
        .sort((a, b) => b.cleanLaps - a.cleanLaps),
    };
  }

  private async pickSession(teamId: string, state: EventTeamTelemetryState | null): Promise<{ subSessionId: number; sessionNum: number } | null> {
    const current = state?.snapshot as { session?: { subSessionId?: number; sessionNum?: number; isRace?: boolean } } | undefined;
    if (current?.session?.isRace && typeof current.session.subSessionId === 'number' && typeof current.session.sessionNum === 'number') {
      return { subSessionId: current.session.subSessionId, sessionNum: current.session.sessionNum };
    }
    const latest = await this.lapsRepository.findOne({ where: { eventTeamId: teamId }, order: { receivedAt: 'DESC' }, select: { subsessionId: true, sessionNum: true } });
    if (latest) return { subSessionId: Number(latest.subsessionId), sessionNum: latest.sessionNum };
    if (typeof current?.session?.subSessionId === 'number' && typeof current.session.sessionNum === 'number') {
      return { subSessionId: current.session.subSessionId, sessionNum: current.session.sessionNum };
    }
    return null;
  }
}

const num = (value: string | null): number | null => (value === null ? null : Number(value));

function toLapView(row: EventTeamTelemetryLap): TelemetryLapView {
  return {
    lap: row.lap,
    lapTimeSeconds: num(row.lapTimeSeconds),
    pitLap: row.pitLap,
    driverCustId: row.driverCustId,
    driverName: row.driverName,
    fuelAtLineLiters: num(row.fuelAtLineLiters),
    fuelSource: row.fuelSource,
    sessionTimeSeconds: Number(row.sessionTimeSeconds),
    position: row.position,
    classPosition: row.classPosition,
    reporterDriving: row.reporterDriving,
  };
}
