import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomInt } from 'node:crypto';
import { DataSource, In, Repository } from 'typeorm';
import { DriverProfile } from '../drivers/driver-profile.entity.js';
import { Event } from '../events/event.entity.js';
import { RaceResultDriverStint } from '../race-results/race-result-driver-stint.entity.js';
import { User } from '../users/user.entity.js';
import { CreateRaffleAdjustmentDto } from './dto/create-raffle-adjustment.dto.js';
import { CreateRaffleCycleDto } from './dto/create-raffle-cycle.dto.js';
import { UpdateRaffleCycleDto } from './dto/update-raffle-cycle.dto.js';
import { UpdateRaffleDrawDto } from './dto/update-raffle-draw.dto.js';
import { RaffleAdjustment } from './raffle-adjustment.entity.js';
import { RaffleCycle } from './raffle-cycle.entity.js';
import { RaffleDraw, type RaffleDrawKind } from './raffle-draw.entity.js';
import {
  buildEntryLines,
  drawWinners,
  drawWindow,
  entriesBefore,
  entriesBetween,
  streakProgress,
  type EntryLine,
  type Participation,
  type PoolEntry,
  type RaffleEventKind,
  type WeeklyEvent,
} from './raffle-rules.js';
import { RaffleWinner } from './raffle-winner.entity.js';

/** A winner has this long to claim the prize before it can be drawn again. */
export const CLAIM_DAYS = 14;

const DEFAULT_PRIZES: Record<RaffleDrawKind, string[]> = {
  QUARTERLY: ['Car or track of choice', 'Car or track of choice', "Custom livery, or pick the next event's car/track"],
  YEARLY: ['1 year of iRacing', '3-month subscription, or 2 to 3 cars/tracks', 'Car or track of choice'],
};

const LEADERBOARD_SIZE = 100;

/** Which event a race result belongs to: its own, else the event of another result of the same race (the same
 * iRacing subsession). Used with the aliases "r" (race_results) and "e" (events). A result nobody linked to an
 * event has none, and counts as a weekly race. */
const EVENT_OF_RESULT =
  '"e"."id" = COALESCE("r"."event_id", (SELECT "r2"."event_id" FROM race_results "r2" WHERE "r2"."subsession_id" = "r"."subsession_id" AND "r2"."event_id" IS NOT NULL LIMIT 1))';
/** The race a result belongs to, for streaks: its event, else its subsession. */
const RACE_ID = `COALESCE("e"."id"::text, 'result:' || "r"."subsession_id"::text)`;
const RESULT_KIND = `COALESCE("e"."kind", 'WEEKLY')`;
const RESULT_TITLE = `COALESCE("e"."title", COALESCE("r"."series_name" || ' · ', '') || "r"."track_name")`;
const RESULT_AT = 'COALESCE("r"."start_time", "e"."starts_at", "r"."end_time", "r"."created_at")';

export interface RaffleLineView {
  reason: EntryLine['reason'];
  entries: number;
  at: Date;
  eventId: string | null;
  eventTitle: string | null;
  note: string | null;
  adjustmentId: string | null;
}

export interface RaffleWinnerView {
  id: string;
  place: number;
  driverProfileId: string;
  displayName: string;
  prize: string;
  status: RaffleWinner['status'];
  claimDeadline: Date;
  claimedAt: Date | null;
  isMe: boolean;
}

export interface RaffleDrawView {
  id: string;
  name: string;
  kind: RaffleDrawKind;
  /** The entries of this draw were earned from this moment (the previous draw's cutoff; the start of the year
   * for the yearly draw) up to `cutoffAt`. */
  countsFrom: Date;
  cutoffAt: Date;
  status: RaffleDraw['status'];
  drawnAt: Date | null;
  prizes: string[];
  /** Entries in the pool, and the viewer's own, counting what was earned in the draw's period. */
  poolTotal: number;
  myEntries: number;
  /** Share of the pool, 0-100 with one decimal; only for a draw that is still to come. */
  myChancePercent: number | null;
  winners: RaffleWinnerView[];
}

export interface RaffleCycleView {
  id: string;
  name: string;
  startsAt: Date;
  endsAt: Date;
}

export interface RaffleOverview {
  cycles: RaffleCycleView[];
  cycle: RaffleCycleView | null;
  me: {
    hasProfile: boolean;
    total: number;
    rank: number | null;
    lines: RaffleLineView[];
    streak: { current: number; target: number; longest: number };
  };
  draws: RaffleDrawView[];
  leaderboard: { driverProfileId: string; displayName: string; entries: number; isMe: boolean }[];
}

export interface RaffleEntriesRow {
  driverProfileId: string;
  displayName: string;
  total: number;
  lines: RaffleLineView[];
}

interface CycleData {
  lines: Map<string, EntryLine[]>;
  participations: Participation[];
  weeklyEvents: WeeklyEvent[];
  names: Map<string, string>;
}

const toView = (cycle: RaffleCycle): RaffleCycleView => ({
  id: cycle.id,
  name: cycle.name,
  startsAt: cycle.startsAt,
  endsAt: cycle.endsAt,
});

const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);

@Injectable()
export class RaffleService {
  constructor(
    @InjectRepository(RaffleCycle) private readonly cyclesRepository: Repository<RaffleCycle>,
    @InjectRepository(RaffleDraw) private readonly drawsRepository: Repository<RaffleDraw>,
    @InjectRepository(RaffleWinner) private readonly winnersRepository: Repository<RaffleWinner>,
    @InjectRepository(RaffleAdjustment) private readonly adjustmentsRepository: Repository<RaffleAdjustment>,
    @InjectRepository(RaceResultDriverStint) private readonly stintsRepository: Repository<RaceResultDriverStint>,
    @InjectRepository(DriverProfile) private readonly profilesRepository: Repository<DriverProfile>,
    private readonly dataSource: DataSource,
  ) {}

  // --- reading ----------------------------------------------------------------------------------

  /** Everything the raffle page needs in one call: the cycle (the running one, or the one asked for),
   * the viewer's own entries, the draws with their winners and the team's standings. */
  async overview(user: User, cycleId?: string): Promise<RaffleOverview> {
    const cycles = await this.cyclesRepository.find({ order: { startsAt: 'DESC' } });
    const cycle = this.pickCycle(cycles, cycleId);
    const profile = await this.profilesRepository.findOne({ where: { userId: user.id } });
    const empty = {
      hasProfile: profile !== null,
      total: 0,
      rank: null,
      lines: [],
      streak: { current: 0, target: 5, longest: 0 },
    };
    if (!cycle) return { cycles: cycles.map(toView), cycle: null, me: empty, draws: [], leaderboard: [] };

    const data = await this.loadCycleData(cycle);
    const draws = await this.drawsRepository.find({
      where: { cycleId: cycle.id },
      relations: { winners: true },
      order: { cutoffAt: 'ASC' },
    });
    const myId = profile?.id ?? null;

    const standings = [...data.lines.entries()]
      .map(([driverProfileId, lines]) => ({ driverProfileId, entries: entriesBefore(lines, null) }))
      .filter((row) => row.entries > 0)
      .sort((a, b) => b.entries - a.entries || (data.names.get(a.driverProfileId) ?? '').localeCompare(data.names.get(b.driverProfileId) ?? ''));
    const myLines = myId ? (data.lines.get(myId) ?? []) : [];
    const myEvents = new Set(data.participations.filter((p) => p.driverProfileId === myId).map((p) => p.eventId));
    const myIndex = standings.findIndex((row) => row.driverProfileId === myId);

    return {
      cycles: cycles.map(toView),
      cycle: toView(cycle),
      me: {
        hasProfile: profile !== null,
        total: entriesBefore(myLines, null),
        rank: myIndex === -1 ? null : myIndex + 1,
        lines: [...myLines].reverse().map(lineView),
        streak: streakProgress(myEvents, data.weeklyEvents, cycle),
      },
      draws: draws.map((draw, i) => this.drawView(draw, drawWindow(draws, i, cycle.startsAt).from, data, myId)),
      leaderboard: standings.slice(0, LEADERBOARD_SIZE).map((row) => ({
        driverProfileId: row.driverProfileId,
        displayName: data.names.get(row.driverProfileId) ?? 'Unknown driver',
        entries: row.entries,
        isMe: row.driverProfileId === myId,
      })),
    };
  }

  /** Admin: every driver's entries of a cycle, with how each was earned. */
  async entriesTable(cycleId: string): Promise<RaffleEntriesRow[]> {
    const cycle = await this.getCycleOrThrow(cycleId);
    const data = await this.loadCycleData(cycle);
    return [...data.lines.entries()]
      .map(([driverProfileId, lines]) => ({
        driverProfileId,
        displayName: data.names.get(driverProfileId) ?? 'Unknown driver',
        total: entriesBefore(lines, null),
        lines: [...lines].reverse().map(lineView),
      }))
      .sort((a, b) => b.total - a.total || a.displayName.localeCompare(b.displayName));
  }

  /** Admin: everyone's entries at the moment a draw was run. */
  async drawPool(drawId: string) {
    const draw = await this.getDrawOrThrow(drawId);
    return draw.poolSnapshot ?? [];
  }

  // --- cycles -----------------------------------------------------------------------------------

  async createCycle(dto: CreateRaffleCycleDto): Promise<RaffleCycleView> {
    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    this.assertWindow(startsAt, endsAt);
    await this.assertNoOverlap(startsAt, endsAt, null);

    const ends = dto.seasonEnds?.map((value) => new Date(value)) ?? this.equalSeasonEnds(startsAt, endsAt, 4);
    ends.forEach((end, i) => {
      if (end <= startsAt || end > endsAt) throw new BadRequestException(`The end of season S${i + 1} must be inside the cycle`);
      if (i > 0 && end <= ends[i - 1]) throw new BadRequestException('Season ends must be in order');
    });

    const cycle = await this.dataSource.transaction(async (manager) => {
      const saved = await manager.save(manager.create(RaffleCycle, { name: dto.name.trim(), startsAt, endsAt }));
      for (const [i, cutoffAt] of ends.entries()) {
        const kind: RaffleDrawKind = i === ends.length - 1 ? 'YEARLY' : 'QUARTERLY';
        await manager.save(
          manager.create(RaffleDraw, {
            cycleId: saved.id,
            name: `S${i + 1}`,
            kind,
            cutoffAt,
            prizes: [...DEFAULT_PRIZES[kind]],
            status: 'PENDING',
          }),
        );
      }
      return saved;
    });
    return toView(cycle);
  }

  async updateCycle(id: string, dto: UpdateRaffleCycleDto): Promise<RaffleCycleView> {
    const cycle = await this.getCycleOrThrow(id);
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : cycle.startsAt;
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : cycle.endsAt;
    const datesChanged = startsAt.getTime() !== cycle.startsAt.getTime() || endsAt.getTime() !== cycle.endsAt.getTime();
    if (datesChanged) {
      this.assertWindow(startsAt, endsAt);
      if (await this.drawsRepository.exists({ where: { cycleId: id, status: 'DRAWN' } })) {
        throw new BadRequestException('A draw has already been run in this cycle, so its dates can no longer change');
      }
      await this.assertNoOverlap(startsAt, endsAt, id);
      const late = await this.drawsRepository
        .createQueryBuilder('d')
        .where('"d"."cycle_id" = :id AND ("d"."cutoff_at" > :endsAt OR "d"."cutoff_at" <= :startsAt)', { id, endsAt, startsAt })
        .getCount();
      if (late > 0) throw new BadRequestException('Some draws have their cutoff outside these dates; change those first');
    }
    if (dto.name !== undefined) cycle.name = dto.name.trim();
    cycle.startsAt = startsAt;
    cycle.endsAt = endsAt;
    return toView(await this.cyclesRepository.save(cycle));
  }

  async deleteCycle(id: string): Promise<void> {
    const cycle = await this.getCycleOrThrow(id);
    if (await this.drawsRepository.exists({ where: { cycleId: id, status: 'DRAWN' } })) {
      throw new BadRequestException('A draw has already been run in this cycle, so it cannot be deleted');
    }
    await this.cyclesRepository.remove(cycle);
  }

  // --- draws ------------------------------------------------------------------------------------

  async updateDraw(id: string, dto: UpdateRaffleDrawDto): Promise<void> {
    const draw = await this.getDrawOrThrow(id);
    if (draw.status === 'DRAWN') throw new BadRequestException('This draw has already been run');
    if (dto.cutoffAt) {
      const cycle = await this.getCycleOrThrow(draw.cycleId);
      const cutoffAt = new Date(dto.cutoffAt);
      if (cutoffAt <= cycle.startsAt || cutoffAt > cycle.endsAt) {
        throw new BadRequestException('The cutoff must be inside the cycle');
      }
      // Seasons follow each other: this cutoff stays between those of the draws before and after it.
      const others = (await this.drawsRepository.find({ where: { cycleId: draw.cycleId }, order: { cutoffAt: 'ASC' } })).filter(
        (d) => d.id !== draw.id,
      );
      const before = [...others].reverse().find((d) => d.cutoffAt < draw.cutoffAt);
      const after = others.find((d) => d.cutoffAt > draw.cutoffAt);
      if ((before && cutoffAt <= before.cutoffAt) || (after && cutoffAt >= after.cutoffAt)) {
        throw new BadRequestException(
          `The cutoff must be after the end of ${before?.name ?? 'the start of the year'} and before the end of ${after?.name ?? 'the year'}`,
        );
      }
      draw.cutoffAt = cutoffAt;
    }
    if (dto.name !== undefined) draw.name = dto.name.trim();
    if (dto.prizes) draw.prizes = dto.prizes.map((p) => p.trim());
    await this.drawsRepository.save(draw);
  }

  /** Runs a draw: freezes the pool (the entries of its period) and picks one winner per
   * prize, weighted by entries, nobody twice. */
  async runDraw(id: string, user: User, early: boolean): Promise<void> {
    const draw = await this.getDrawOrThrow(id);
    if (draw.status === 'DRAWN') throw new ConflictException('This draw has already been run');
    const now = new Date();
    if (now < draw.cutoffAt && !early) {
      throw new BadRequestException('The cutoff of this draw has not passed yet');
    }
    const cycle = await this.getCycleOrThrow(draw.cycleId);
    const data = await this.loadCycleData(cycle);
    // A quarterly draw only uses what was earned since the previous draw; the yearly draw the whole year.
    const siblings = await this.drawsRepository.find({ where: { cycleId: draw.cycleId }, order: { cutoffAt: 'ASC' } });
    const { from } = drawWindow(siblings, siblings.findIndex((d) => d.id === draw.id), cycle.startsAt);
    // Run early, the period ends now (and the cutoff is moved to now, so the next draw starts from there).
    const to = early && now < draw.cutoffAt ? now : draw.cutoffAt;
    if (to <= from) throw new BadRequestException('The period of this draw has not started yet');
    const pool = this.poolAt(data, from, to);
    const picked = drawWinners(pool, draw.prizes.length, (n) => randomInt(n));
    if (picked.length === 0) throw new BadRequestException('No one has any entries for this draw yet');

    await this.dataSource.transaction(async (manager) => {
      draw.cutoffAt = to;
      draw.status = 'DRAWN';
      draw.drawnAt = now;
      draw.drawnByUserId = user.id;
      draw.poolSnapshot = pool.map((p) => ({
        driverProfileId: p.driverProfileId,
        displayName: data.names.get(p.driverProfileId) ?? 'Unknown driver',
        entries: p.entries,
      }));
      await manager.save(draw);
      for (const [i, driverProfileId] of picked.entries()) {
        await manager.save(
          manager.create(RaffleWinner, {
            drawId: draw.id,
            place: i + 1,
            driverProfileId,
            displayName: data.names.get(driverProfileId) ?? 'Unknown driver',
            prize: draw.prizes[i],
            status: 'UNCLAIMED',
            claimDeadline: addDays(now, CLAIM_DAYS),
          }),
        );
      }
    });
  }

  async setWinnerClaimed(id: string, claimed: boolean): Promise<void> {
    const winner = await this.getWinnerOrThrow(id);
    if (winner.status === 'FORFEITED') throw new BadRequestException('This prize was forfeited and drawn again');
    winner.status = claimed ? 'CLAIMED' : 'UNCLAIMED';
    winner.claimedAt = claimed ? new Date() : null;
    await this.winnersRepository.save(winner);
  }

  /** The winner did not claim in time: their place is drawn again from the same pool, among drivers who
   * have not won in this draw yet. */
  async redrawWinner(id: string): Promise<void> {
    const winner = await this.getWinnerOrThrow(id);
    if (winner.status !== 'UNCLAIMED') throw new BadRequestException('Only an unclaimed prize can be drawn again');
    const draw = await this.getDrawOrThrow(winner.drawId);
    const everyone = await this.winnersRepository.find({ where: { drawId: draw.id } });
    const exclude = new Set(everyone.map((w) => w.driverProfileId));
    const pool: PoolEntry[] = (draw.poolSnapshot ?? []).map((p) => ({ driverProfileId: p.driverProfileId, entries: p.entries }));
    const [next] = drawWinners(pool, 1, (n) => randomInt(n), exclude);
    if (!next) throw new BadRequestException('There is no one left in the pool to draw');
    const name = draw.poolSnapshot?.find((p) => p.driverProfileId === next)?.displayName ?? 'Unknown driver';

    await this.dataSource.transaction(async (manager) => {
      winner.status = 'FORFEITED';
      await manager.save(winner);
      await manager.save(
        manager.create(RaffleWinner, {
          drawId: draw.id,
          place: winner.place,
          driverProfileId: next,
          displayName: name,
          prize: winner.prize,
          status: 'UNCLAIMED',
          claimDeadline: addDays(new Date(), CLAIM_DAYS),
        }),
      );
    });
  }

  // --- adjustments ------------------------------------------------------------------------------

  async addAdjustment(cycleId: string, dto: CreateRaffleAdjustmentDto, user: User): Promise<void> {
    const cycle = await this.getCycleOrThrow(cycleId);
    const profile = await this.profilesRepository.findOne({ where: { id: dto.driverProfileId } });
    if (!profile) throw new NotFoundException('Driver not found');
    let effectiveAt = dto.effectiveAt ? new Date(dto.effectiveAt) : new Date();
    if (dto.effectiveAt) {
      if (effectiveAt < cycle.startsAt || effectiveAt >= cycle.endsAt) {
        throw new BadRequestException('The date must be inside the cycle');
      }
    } else if (effectiveAt >= cycle.endsAt) {
      effectiveAt = new Date(cycle.endsAt.getTime() - 1);
    } else if (effectiveAt < cycle.startsAt) {
      effectiveAt = cycle.startsAt;
    }
    await this.adjustmentsRepository.save(
      this.adjustmentsRepository.create({
        cycleId,
        driverProfileId: profile.id,
        delta: dto.delta,
        reason: dto.reason.trim(),
        effectiveAt,
        createdByUserId: user.id,
      }),
    );
  }

  async removeAdjustment(id: string): Promise<void> {
    const adjustment = await this.adjustmentsRepository.findOne({ where: { id } });
    if (!adjustment) throw new NotFoundException('Adjustment not found');
    await this.adjustmentsRepository.remove(adjustment);
  }

  // --- internals --------------------------------------------------------------------------------

  private pickCycle(cyclesNewestFirst: RaffleCycle[], cycleId?: string): RaffleCycle | null {
    if (cycleId) return cyclesNewestFirst.find((c) => c.id === cycleId) ?? null;
    const now = new Date();
    return (
      cyclesNewestFirst.find((c) => c.startsAt <= now && now < c.endsAt) ??
      cyclesNewestFirst.find((c) => c.startsAt <= now) ??
      cyclesNewestFirst[cyclesNewestFirst.length - 1] ??
      null
    );
  }

  private poolAt(data: CycleData, from: Date, to: Date): PoolEntry[] {
    return [...data.lines.entries()]
      .map(([driverProfileId, lines]) => ({ driverProfileId, entries: entriesBetween(lines, from, to) }))
      .filter((p) => p.entries > 0);
  }

  private drawView(draw: RaffleDraw, countsFrom: Date, data: CycleData, myId: string | null): RaffleDrawView {
    // After a draw the frozen pool is the truth; before it, what is earned so far in the draw's period.
    const frozen = draw.poolSnapshot;
    const pool = frozen ?? this.poolAt(data, countsFrom, draw.cutoffAt);
    const poolTotal = pool.reduce((sum, p) => sum + p.entries, 0);
    const myEntries = myId ? (pool.find((p) => p.driverProfileId === myId)?.entries ?? 0) : 0;
    return {
      id: draw.id,
      name: draw.name,
      kind: draw.kind,
      countsFrom,
      cutoffAt: draw.cutoffAt,
      status: draw.status,
      drawnAt: draw.drawnAt,
      prizes: draw.prizes,
      poolTotal,
      myEntries,
      myChancePercent:
        draw.status === 'PENDING' && poolTotal > 0 && myEntries > 0 ? Math.round((myEntries / poolTotal) * 1000) / 10 : null,
      winners: [...(draw.winners ?? [])]
        .sort((a, b) => a.place - b.place || a.createdAt.getTime() - b.createdAt.getTime())
        .map((w) => ({
          id: w.id,
          place: w.place,
          driverProfileId: w.driverProfileId,
          displayName: w.displayName,
          prize: w.prize,
          status: w.status,
          claimDeadline: w.claimDeadline,
          claimedAt: w.claimedAt,
          isMe: w.driverProfileId === myId,
        })),
    };
  }

  /** Reads the races and corrections the rules need and turns them into everyone's entry lines. */
  private async loadCycleData(cycle: RaffleCycle): Promise<CycleData> {
    // One row per driver per race result in which they drove at least a lap: each of them earns entries. A
    // result takes its kind and title from its event (its own, or that of another result of the same race);
    // without any event it counts as a weekly race. Never limited to the cycle: the first-race bonus needs the
    // whole history.
    const rows = await this.stintsRepository
      .createQueryBuilder('s')
      .innerJoin('s.raceResult', 'r')
      .leftJoin(Event, 'e', EVENT_OF_RESULT)
      .where('"s"."driver_profile_id" IS NOT NULL')
      .andWhere('"s"."laps_complete" > 0')
      .select('"s"."driver_profile_id"', 'driverProfileId')
      .addSelect('"r"."id"', 'resultId')
      .addSelect(RACE_ID, 'raceId')
      .addSelect(RESULT_TITLE, 'eventTitle')
      .addSelect(RESULT_KIND, 'kind')
      .addSelect(RESULT_AT, 'at')
      .getRawMany<{
        driverProfileId: string;
        resultId: string;
        raceId: string;
        eventTitle: string;
        kind: RaffleEventKind;
        at: Date | string;
      }>();
    const participations: Participation[] = rows.map((row) => ({
      driverProfileId: row.driverProfileId,
      resultId: row.resultId,
      raceId: row.raceId,
      eventId: row.raceId,
      eventTitle: row.eventTitle,
      kind: row.kind,
      at: new Date(row.at),
    }));

    // Every weekly race that has been run by anyone: the sequence streaks follow. Results of one race count once.
    const weeklyRows = await this.stintsRepository.manager
      .createQueryBuilder()
      .select(RACE_ID, 'eventId')
      .addSelect(`MIN(${RESULT_AT})`, 'at')
      .from('race_results', 'r')
      .leftJoin('events', 'e', EVENT_OF_RESULT)
      .where(`${RESULT_KIND} = 'WEEKLY'`)
      .groupBy(RACE_ID)
      .getRawMany<{ eventId: string; at: Date | string }>();
    const weeklyEvents: WeeklyEvent[] = weeklyRows.map((row) => ({ eventId: row.eventId, at: new Date(row.at) }));

    const adjustments = await this.adjustmentsRepository.find({ where: { cycleId: cycle.id } });
    const lines = buildEntryLines(participations, weeklyEvents, adjustments, cycle);

    const ids = [...lines.keys()];
    const profiles = ids.length > 0 ? await this.profilesRepository.find({ where: { id: In(ids) } }) : [];
    const names = new Map(profiles.map((p) => [p.id, p.displayName]));
    return { lines, participations, weeklyEvents, names };
  }

  private equalSeasonEnds(startsAt: Date, endsAt: Date, count: number): Date[] {
    const span = endsAt.getTime() - startsAt.getTime();
    return Array.from({ length: count }, (_, i) => (i === count - 1 ? endsAt : new Date(startsAt.getTime() + Math.round((span * (i + 1)) / count))));
  }

  private assertWindow(startsAt: Date, endsAt: Date) {
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
      throw new BadRequestException('The end of the cycle must be after its start');
    }
  }

  private async assertNoOverlap(startsAt: Date, endsAt: Date, ignoreId: string | null) {
    const overlapping = await this.cyclesRepository
      .createQueryBuilder('c')
      .where('"c"."starts_at" < :endsAt AND "c"."ends_at" > :startsAt', { startsAt, endsAt })
      .andWhere(ignoreId ? '"c"."id" <> :ignoreId' : '1=1', { ignoreId })
      .getOne();
    if (overlapping) throw new ConflictException(`These dates overlap the cycle "${overlapping.name}"`);
  }

  private async getCycleOrThrow(id: string): Promise<RaffleCycle> {
    const cycle = await this.cyclesRepository.findOne({ where: { id } });
    if (!cycle) throw new NotFoundException('Raffle cycle not found');
    return cycle;
  }

  private async getDrawOrThrow(id: string): Promise<RaffleDraw> {
    const draw = await this.drawsRepository.findOne({ where: { id } });
    if (!draw) throw new NotFoundException('Raffle draw not found');
    return draw;
  }

  private async getWinnerOrThrow(id: string): Promise<RaffleWinner> {
    const winner = await this.winnersRepository.findOne({ where: { id } });
    if (!winner) throw new NotFoundException('Winner not found');
    return winner;
  }
}

const lineView = (line: EntryLine): RaffleLineView => ({ ...line });
