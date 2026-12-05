/** The season raffle's rules as pure functions, so they can be tested without a database.
 *
 * A driver earns entries by taking part in a race of the team (a stint with at least one lap in an
 * imported result that is linked to an event):
 *  - 1 entry for a weekly race, 5 for a special event
 *  - +2 once, for the first race they ever drove with the team
 *  - +1 for every 5th weekly race in a row
 * Entries stack over a raffle year (a "cycle") and a draw uses everything earned before its cutoff.
 */

export const WEEKLY_RACE_ENTRIES = 1;
export const SPECIAL_EVENT_ENTRIES = 5;
export const FIRST_RACE_BONUS = 2;
export const STREAK_BONUS = 1;
/** Weekly races in a row that earn one streak bonus entry (and again for every further run of this many). */
export const STREAK_LENGTH = 5;

export type EntryReason = 'WEEKLY_RACE' | 'SPECIAL_EVENT' | 'FIRST_RACE' | 'STREAK' | 'ADJUSTMENT';

export type RaffleEventKind = 'WEEKLY' | 'SPECIAL';

/** One driver being in one race result. Every result a driver is in earns entries, so a driver who is in two
 * results of the same race (two teams, two cars) is credited for both. */
export interface Participation {
  driverProfileId: string;
  /** The race result: the unit that earns entries. */
  resultId: string;
  /** The race the result belongs to, for streaks: the event, or the iRacing subsession of a result that has no
   * event. Results of the same race share it. Defaults to `eventId`. */
  raceId?: string;
  /** What the entry line shows. */
  eventId: string;
  eventTitle: string;
  kind: RaffleEventKind;
  /** When the race was run (the result's start time, else the event's start). */
  at: Date;
}

/** A weekly race that has been run, whoever took part: the sequence streaks are counted along. `eventId`
 * holds the race id (see Participation.raceId). */
export interface WeeklyEvent {
  eventId: string;
  at: Date;
}

const raceOf = (p: Participation) => p.raceId ?? p.eventId;

export interface Adjustment {
  id: string;
  driverProfileId: string;
  delta: number;
  reason: string;
  effectiveAt: Date;
}

export interface EntryLine {
  reason: EntryReason;
  entries: number;
  at: Date;
  eventId: string | null;
  eventTitle: string | null;
  /** Free text: an adjustment's reason. */
  note: string | null;
  adjustmentId: string | null;
}

export interface Window {
  startsAt: Date;
  endsAt: Date;
}

const inWindow = (at: Date, window: Window) => at >= window.startsAt && at < window.endsAt;

/** A driver is in a result once, however many rows say so. */
function dedupe(participations: Participation[]): Participation[] {
  const seen = new Map<string, Participation>();
  for (const p of participations) {
    const key = `${p.driverProfileId}|${p.resultId}`;
    const existing = seen.get(key);
    if (!existing || p.at < existing.at) seen.set(key, p);
  }
  return [...seen.values()];
}

/** Every entry line of every driver for one cycle, oldest first. `participations` must hold the
 * drivers' whole history (the first-race bonus needs to know whether an earlier race exists), not only
 * the cycle's. */
export function buildEntryLines(
  participations: Participation[],
  weeklyEvents: WeeklyEvent[],
  adjustments: Adjustment[],
  cycle: Window,
): Map<string, EntryLine[]> {
  const byDriver = new Map<string, EntryLine[]>();
  const push = (driverProfileId: string, line: EntryLine) => {
    const lines = byDriver.get(driverProfileId) ?? [];
    lines.push(line);
    byDriver.set(driverProfileId, lines);
  };

  const all = dedupe(participations);

  // Race entries, within the cycle.
  for (const p of all) {
    if (!inWindow(p.at, cycle)) continue;
    push(p.driverProfileId, {
      reason: p.kind === 'WEEKLY' ? 'WEEKLY_RACE' : 'SPECIAL_EVENT',
      entries: p.kind === 'WEEKLY' ? WEEKLY_RACE_ENTRIES : SPECIAL_EVENT_ENTRIES,
      at: p.at,
      eventId: p.eventId,
      eventTitle: p.eventTitle,
      note: null,
      adjustmentId: null,
    });
  }

  // First race ever with the team: awarded in the cycle that contains it.
  const firstByDriver = new Map<string, Participation>();
  for (const p of all) {
    const first = firstByDriver.get(p.driverProfileId);
    if (!first || p.at < first.at) firstByDriver.set(p.driverProfileId, p);
  }
  for (const [driverProfileId, first] of firstByDriver) {
    if (!inWindow(first.at, cycle)) continue;
    push(driverProfileId, {
      reason: 'FIRST_RACE',
      entries: FIRST_RACE_BONUS,
      at: first.at,
      eventId: first.eventId,
      eventTitle: first.eventTitle,
      note: null,
      adjustmentId: null,
    });
  }

  // Streaks: along the cycle's weekly races in order, a driver who raced every one keeps a run going;
  // missing one resets it. Every STREAK_LENGTH-th race of a run earns the bonus.
  const weekly = weeklyEvents.filter((w) => inWindow(w.at, cycle)).sort((a, b) => a.at.getTime() - b.at.getTime());
  const weeklyTitles = new Map(all.filter((p) => p.kind === 'WEEKLY').map((p) => [raceOf(p), p.eventTitle]));
  const racedWeekly = new Map<string, Set<string>>();
  for (const p of all) {
    if (p.kind !== 'WEEKLY') continue;
    const set = racedWeekly.get(p.driverProfileId) ?? new Set<string>();
    set.add(raceOf(p));
    racedWeekly.set(p.driverProfileId, set);
  }
  for (const [driverProfileId, events] of racedWeekly) {
    let run = 0;
    for (const w of weekly) {
      if (!events.has(w.eventId)) {
        run = 0;
        continue;
      }
      run += 1;
      if (run % STREAK_LENGTH === 0) {
        push(driverProfileId, {
          reason: 'STREAK',
          entries: STREAK_BONUS,
          at: w.at,
          eventId: w.eventId,
          eventTitle: weeklyTitles.get(w.eventId) ?? null,
          note: null,
          adjustmentId: null,
        });
      }
    }
  }

  // Manual corrections by an admin.
  for (const a of adjustments) {
    if (!inWindow(a.effectiveAt, cycle)) continue;
    push(a.driverProfileId, {
      reason: 'ADJUSTMENT',
      entries: a.delta,
      at: a.effectiveAt,
      eventId: null,
      eventTitle: null,
      note: a.reason,
      adjustmentId: a.id,
    });
  }

  for (const lines of byDriver.values()) lines.sort((a, b) => a.at.getTime() - b.at.getTime());
  return byDriver;
}

/** A driver's entries earned from `from` (inclusive) up to `to` (exclusive); null = no limit on that side.
 * Never below zero. */
export function entriesBetween(lines: EntryLine[] | undefined, from: Date | null, to: Date | null): number {
  if (!lines) return 0;
  const total = lines.reduce(
    (sum, line) => sum + ((from === null || line.at >= from) && (to === null || line.at < to) ? line.entries : 0),
    0,
  );
  return Math.max(0, total);
}

/** A driver's entries earned strictly before `cutoff` (never below zero). */
export function entriesBefore(lines: EntryLine[] | undefined, cutoff: Date | null): number {
  return entriesBetween(lines, null, cutoff);
}

export interface DrawWindowInput {
  kind: 'QUARTERLY' | 'YEARLY';
  cutoffAt: Date;
}

/** Which entries a draw uses: a quarterly draw only the ones earned since the previous draw's cutoff (or the
 * start of the cycle for the first), the yearly draw everything earned in the cycle. `draws` are the cycle's
 * draws, oldest cutoff first. */
export function drawWindow(draws: DrawWindowInput[], index: number, cycleStart: Date): { from: Date; to: Date } {
  const draw = draws[index];
  const from = draw.kind === 'YEARLY' || index === 0 ? cycleStart : draws[index - 1].cutoffAt;
  return { from, to: draw.cutoffAt };
}

/** How far a driver is into the current run of weekly races: `current` of `STREAK_LENGTH`. */
export function streakProgress(
  driverEvents: Set<string>,
  weeklyEvents: WeeklyEvent[],
  cycle: Window,
): { current: number; target: number; longest: number } {
  const weekly = weeklyEvents.filter((w) => inWindow(w.at, cycle)).sort((a, b) => a.at.getTime() - b.at.getTime());
  let run = 0;
  let longest = 0;
  for (const w of weekly) {
    run = driverEvents.has(w.eventId) ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return { current: run % STREAK_LENGTH, target: STREAK_LENGTH, longest };
}

export interface PoolEntry {
  driverProfileId: string;
  entries: number;
}

/** Picks `places` different drivers, each draw weighted by entries (one ticket per entry), nobody twice.
 * `randomInt(n)` must return an integer in [0, n). Drivers in `exclude` or with no entries never win. */
export function drawWinners(
  pool: PoolEntry[],
  places: number,
  randomInt: (maxExclusive: number) => number,
  exclude: ReadonlySet<string> = new Set(),
): string[] {
  const remaining = pool.filter((p) => p.entries > 0 && !exclude.has(p.driverProfileId));
  const winners: string[] = [];
  while (winners.length < places && remaining.length > 0) {
    const total = remaining.reduce((sum, p) => sum + p.entries, 0);
    let ticket = randomInt(total);
    let picked = 0;
    for (let i = 0; i < remaining.length; i += 1) {
      ticket -= remaining[i].entries;
      if (ticket < 0) {
        picked = i;
        break;
      }
    }
    winners.push(remaining[picked].driverProfileId);
    remaining.splice(picked, 1);
  }
  return winners;
}
