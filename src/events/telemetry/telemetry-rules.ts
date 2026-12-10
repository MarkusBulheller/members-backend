/** The rules of the team live telemetry (sent by the W2W Overlays desktop app), as pure functions so they
 * can be tested without a database or a clock. The sender's contract is fixed: see the overlay project's
 * docs/live-feed.md. */

export type FuelSource = 'real' | 'estimated';

/** A reporter that is not driving may take over the live status once the driving reporter has been quiet
 * this long (the driver's app closed, or the driver got out of the car). */
export const STATUS_TAKEOVER_MS = 15_000;

// --- laps ------------------------------------------------------------------------------------------

/** A lap that is already stored is replaced only by a copy from a reporter who was driving, when the stored
 * copy came from someone watching (real fuel beats estimated fuel). A retry or a worse copy is ignored. */
export function shouldReplaceLap(stored: { reporterDriving: boolean }, incoming: { reporterDriving: boolean }): boolean {
  return !stored.reporterDriving && incoming.reporterDriving;
}

// --- live status -----------------------------------------------------------------------------------

export interface StoredStatus {
  reporterDriving: boolean;
  reporterCustId?: number | null;
  receivedAt: Date;
}

/** A driving reporter's status always wins, and a reporter always updates their own earlier status (a
 * driver who got out of the car keeps reporting, now as a watcher). Another watcher's status replaces the
 * stored one only if that one is from a watcher too, or the driving reporter has gone quiet. */
export function shouldReplaceStatus(
  stored: StoredStatus | null,
  incoming: { reporterDriving: boolean; reporterCustId?: number | null },
  now: Date,
): boolean {
  if (!stored || incoming.reporterDriving || !stored.reporterDriving) return true;
  const sameReporter = incoming.reporterCustId != null && incoming.reporterCustId === stored.reporterCustId;
  return sameReporter || now.getTime() - stored.receivedAt.getTime() > STATUS_TAKEOVER_MS;
}

// --- which car -------------------------------------------------------------------------------------

/** The car a team's data is about, per race instance (iRacing subsession). */
export interface CarAnchor {
  subSessionId: number;
  carIdx: number;
  /** Whether a reporter in the car set it (then it is certain). */
  setByDriver: boolean;
}

export type CarDecision =
  /** First data of this race instance: this car is the team's car from now on. */
  | 'set'
  /** The same car as before. */
  | 'accept'
  /** The driver of the team is in this car, and the earlier car only came from someone watching: switch to
   * this one and drop what was stored about the other car. */
  | 'reanchor'
  /** Data about another car than the team's: refused. */
  | 'reject';

/** One token belongs to one team car. Data about any other car of the same race (for example an app set up
 * with the wrong team's token) is refused, so two cars can never mix in one team's laps. */
export function decideCar(anchor: CarAnchor | null, incoming: { subSessionId: number; carIdx: number; driving: boolean }): CarDecision {
  if (!anchor || anchor.subSessionId !== incoming.subSessionId) return 'set';
  if (anchor.carIdx === incoming.carIdx) return 'accept';
  if (incoming.driving && !anchor.setByDriver) return 'reanchor';
  return 'reject';
}

// --- actual stints ---------------------------------------------------------------------------------

export interface TelemetryLapRow {
  lap: number;
  lapTimeSeconds: number | null;
  pitLap: boolean;
  driverCustId: number | null;
  driverName: string;
  fuelAtLineLiters: number | null;
  fuelSource: FuelSource | null;
  sessionTimeSeconds: number;
}

export interface ActualStint {
  index: number;
  driverCustId: number | null;
  driverName: string;
  fromLap: number;
  toLap: number;
  laps: number;
  /** Trips through the pits inside the stint that were no real stop: no driver change and no refuel (a
   * drive-through penalty, for example). A stop that refuels, or changes the driver, ends the stint. */
  pitStops: number;
  /** Average of the clean laps (no pit lap, not the race's first lap, within 107% of the stint's median). */
  avgLapTime: number | null;
  cleanLaps: number;
  /** Litres per lap from consecutive fuel readings; real readings when the stint has any. */
  fuelPerLap: number | null;
  fuelPerLapSource: FuelSource | null;
  /** iRacing session clock (seconds) when the stint started and when its last lap was completed. */
  startSessionTime: number | null;
  endSessionTime: number;
}

/** A lap more than this much slower than the stint's median is left out of the average (yellows, incidents). */
const CLEAN_LAP_FACTOR = 1.07;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

/** The clean lap times of one stint: no pit lap, not the race's first lap, and within 107% of the stint's
 * median (drops yellows and incidents). The same rule everywhere a stint's pace is shown. */
export function cleanLapTimes(stintLaps: TelemetryLapRow[]): number[] {
  const timed = stintLaps.filter((l) => !l.pitLap && l.lap > 1 && l.lapTimeSeconds !== null).map((l) => l.lapTimeSeconds as number);
  const limit = timed.length > 0 ? median(timed) * CLEAN_LAP_FACTOR : 0;
  return timed.filter((t) => t <= limit);
}

/** Litres used on each lap of a stint, from the fuel at the line of the lap before and this one. Only laps
 * that are not pit laps (no refuel in them) and where the tank went down. `source` picks which readings
 * count: real ones only, or any. */
function fuelUses(stintLaps: TelemetryLapRow[], byLap: Map<number, TelemetryLapRow>, source: 'real' | 'any'): number[] {
  const uses: number[] = [];
  for (const lap of stintLaps) {
    const before = byLap.get(lap.lap - 1);
    if (!before || lap.pitLap || lap.fuelAtLineLiters === null || before.fuelAtLineLiters === null) continue;
    if (source === 'real' && (lap.fuelSource !== 'real' || before.fuelSource !== 'real')) continue;
    const used = before.fuelAtLineLiters - lap.fuelAtLineLiters;
    if (used > 0) uses.push(used);
  }
  return uses;
}

function sameDriver(a: TelemetryLapRow, b: TelemetryLapRow): boolean {
  return a.driverCustId !== null && b.driverCustId !== null ? a.driverCustId === b.driverCustId : a.driverName === b.driverName;
}

/** At least this many litres more in the tank than at the line before: the car was refuelled. */
const REFUEL_MIN_LITERS = 1;

/** The laps where a new stint starts although the driver stays: a stop with a refuel (every planned stint is
 * one tank, whoever drives it). Looks at each run of pit laps in a row: the stint starts at the lap where the
 * fuel at the line jumps up. When the fuel is unknown the stop still counts: the stint starts with the second lap
 * of the run (or the lap after a single pit lap). A run where every reading is known and the tank never fills
 * (a drive-through) is not a stop, and a run that holds a driver change is left to the driver rule. */
function refuelStarts(ordered: TelemetryLapRow[], byLap: Map<number, TelemetryLapRow>): Set<number> {
  const starts = new Set<number>();
  let i = 0;
  while (i < ordered.length) {
    if (!ordered[i].pitLap) {
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < ordered.length && ordered[j + 1].pitLap && ordered[j + 1].lap === ordered[j].lap + 1) j += 1;
    const run = ordered.slice(i, j + 1);
    const before = byLap.get(run[0].lap - 1);
    const after = byLap.get(run[run.length - 1].lap + 1);
    i = j + 1;

    const sequence = [...(before ? [before] : []), ...run, ...(after ? [after] : [])];
    if (sequence.some((l, k) => k > 0 && !sameDriver(sequence[k - 1], l))) continue;

    let jump: TelemetryLapRow | undefined;
    let unknown = !before;
    for (const lap of run) {
      const previous = byLap.get(lap.lap - 1);
      if (!previous || previous.fuelAtLineLiters === null || lap.fuelAtLineLiters === null) {
        unknown = true;
        continue;
      }
      if (lap.fuelAtLineLiters - previous.fuelAtLineLiters >= REFUEL_MIN_LITERS) {
        jump = lap;
        break;
      }
    }
    if (jump) starts.add(jump.lap);
    else if (unknown && before) {
      if (run.length >= 2) starts.add(run[1].lap);
      else if (after) starts.add(after.lap);
    }
  }
  // A refuel outside any pit lap (the pit flag missed the stop, e.g. the lap data around it is incomplete): the
  // tank filled between two real readings of the same driver. Real readings only, and a clearly bigger jump than
  // the noise of a refuel check.
  for (const lap of ordered) {
    const previous = byLap.get(lap.lap - 1);
    if (!previous || lap.pitLap || previous.pitLap || starts.has(lap.lap)) continue;
    if (lap.fuelSource !== 'real' || previous.fuelSource !== 'real') continue;
    if (lap.fuelAtLineLiters === null || previous.fuelAtLineLiters === null) continue;
    if (!sameDriver(previous, lap)) continue;
    if (lap.fuelAtLineLiters - previous.fuelAtLineLiters >= UNFLAGGED_REFUEL_MIN_LITERS) starts.add(lap.lap);
  }
  return starts;
}

/** Outside a pit run only a big rise in the tank counts as a refuel. */
const UNFLAGGED_REFUEL_MIN_LITERS = 5;

/** Splits the laps of one race into the stints that were actually driven: a new stint starts whenever the
 * driver changes or the car is refuelled at a stop, so a driver who goes straight back out is on a new stint,
 * like the planner's. A trip through the pits without either stays in the stint. */
export function deriveStints(laps: TelemetryLapRow[]): ActualStint[] {
  const ordered = [...laps].sort((a, b) => a.lap - b.lap);
  const byLap = new Map(ordered.map((l) => [l.lap, l]));
  const refuels = refuelStarts(ordered, byLap);
  const groups: TelemetryLapRow[][] = [];
  for (const lap of ordered) {
    const current = groups[groups.length - 1];
    const previous = current?.[current.length - 1];
    if (current && previous !== undefined && sameDriver(previous, lap) && !refuels.has(lap.lap)) current.push(lap);
    else groups.push([lap]);
  }

  return groups.map((stintLaps, index) => {
    const first = stintLaps[0];
    const last = stintLaps[stintLaps.length - 1];

    const clean = cleanLapTimes(stintLaps);

    let fuelPerLapSource: FuelSource | null = 'real';
    let uses = fuelUses(stintLaps, byLap, 'real');
    if (uses.length === 0) {
      uses = fuelUses(stintLaps, byLap, 'any');
      fuelPerLapSource = uses.length > 0 ? 'estimated' : null;
    }

    // A trip through the pits inside the stint: pit laps that are neither at its start (the out-lap of a stop)
    // nor, when another stint follows, at its end (the in-lap of that stop). Consecutive pit laps are one trip.
    let trailingPit = stintLaps.length;
    while (index < groups.length - 1 && trailingPit > 0 && stintLaps[trailingPit - 1].pitLap) trailingPit -= 1;
    let pitStops = 0;
    stintLaps.forEach((l, i) => {
      if (l.pitLap && i > 0 && i < trailingPit && !stintLaps[i - 1].pitLap) pitStops += 1;
    });

    const lapBefore = byLap.get(first.lap - 1);
    const startSessionTime =
      lapBefore?.sessionTimeSeconds ?? (first.lapTimeSeconds !== null ? round(first.sessionTimeSeconds - first.lapTimeSeconds, 3) : null);

    return {
      index,
      driverCustId: first.driverCustId,
      driverName: first.driverName,
      fromLap: first.lap,
      toLap: last.lap,
      laps: stintLaps.length,
      pitStops,
      avgLapTime: clean.length > 0 ? round(clean.reduce((a, b) => a + b, 0) / clean.length, 3) : null,
      cleanLaps: clean.length,
      fuelPerLap: uses.length > 0 ? round(uses.reduce((a, b) => a + b, 0) / uses.length, 3) : null,
      fuelPerLapSource,
      startSessionTime,
      endSessionTime: last.sessionTimeSeconds,
    };
  });
}

// --- automatic "Start now" -------------------------------------------------------------------------

/** A stall time under this (seconds) is a drive-through, not a stop. */
const MIN_STALL_SECONDS = 2;
/** After a stop that a stint was started in, this much longer than the pit lane time must pass before another
 * stint may be started by a stop. */
const STOP_GRACE_SECONDS = 20;
/** A stop in the first minutes of a stint is a correction of that stint (it is started over); a later stop
 * with the same driver is the end of a tank, so a new stint is added. */
const EARLY_STOP_SECONDS = 5 * 60;

export interface AutoStartInput {
  raceMode: boolean;
  /** The status now and the one stored before it (null when there was none). */
  now: { subSessionId: number; sessionNum: number; isRace: boolean; driverCustId: number | null };
  before: { subSessionId: number; sessionNum: number; driverCustId: number | null } | null;
  /** A stop timed since the status before (seconds in the pit lane and in the box), null when there was none. */
  stop: { lane: number; stall: number } | null;
  nowMs: number;
  /** The team's stints in plan order. */
  stints: { id: string; driverUserId: string | null; started: boolean; startedAtMs: number | null }[];
  /** The member behind an iRacing id (null when the driver is not on the roster). */
  userIdOfDriver: string | null;
}

export interface AutoStart {
  /** start: the next stint is started. restart: the running stint is started over. insert: a new stint for the
   * driver is added after the running one and started (`stintId` is the running one). */
  action: 'start' | 'restart' | 'insert';
  stintId: string;
  /** The driver to put on the stint that starts, when the one in the car is not the one planned (null: keep it).
   * For an insert it is the driver of the new stint. */
  setDriverUserId: string | null;
}

/** What a driver change or a timed stop does to the plan, or null. Only in race mode, only in a race session,
 * only for a driver on the roster. The next stint is started when its planned driver is the one in the car (or,
 * after a change of driver, when someone else is: the plan then gets the driver who is). When the same driver
 * stays in and the next stint is not his: in the first minutes of the running stint it is started over, later
 * a stint for him is added after the running one. A new stint begins when the driver in the car changes, or when
 * the same driver comes out of a timed stop (a stop that did not already start a stint through a driver change,
 * and never for a drive-through). */
export function autoStartStint(input: AutoStartInput): AutoStart | null {
  const { now, before } = input;
  if (!input.raceMode || !now.isRace || !before) return null;
  if (before.subSessionId !== now.subSessionId || before.sessionNum !== now.sessionNum) return null;
  if (!input.userIdOfDriver) return null;

  const changed = before.driverCustId !== null && now.driverCustId !== null && before.driverCustId !== now.driverCustId;
  let last = -1;
  input.stints.forEach((s, i) => {
    if (s.started) last = i;
  });
  const current = last >= 0 ? input.stints[last] : null;
  const next = input.stints[last + 1];

  if (!changed) {
    // Same driver: only out of a real stop, with a stint running, and not the stop a driver change started.
    if (!input.stop || input.stop.stall < MIN_STALL_SECONDS || !current) return null;
    if (current.startedAtMs !== null && input.nowMs - current.startedAtMs < (input.stop.lane + STOP_GRACE_SECONDS) * 1000) return null;
  }

  if (next && !next.started && next.driverUserId === input.userIdOfDriver) {
    return { action: 'start', stintId: next.id, setDriverUserId: null };
  }
  if (!changed && current) {
    const early = current.startedAtMs !== null && input.nowMs - current.startedAtMs < EARLY_STOP_SECONDS * 1000;
    if (early && current.driverUserId === input.userIdOfDriver) return { action: 'restart', stintId: current.id, setDriverUserId: null };
    return { action: 'insert', stintId: current.id, setDriverUserId: input.userIdOfDriver };
  }
  if (!next || next.started) return null;
  return { action: 'start', stintId: next.id, setDriverUserId: input.userIdOfDriver };
}

// --- pace from earlier races -----------------------------------------------------------------------

export interface PaceFigures {
  /** Average clean lap time (weighted by clean laps), seconds. */
  lapTime: number | null;
  cleanLaps: number;
  /** Litres per lap (weighted by stint laps); from real readings when there are any. */
  fuelPerLap: number | null;
  fuelPerLapSource: FuelSource | null;
  laps: number;
}

/** Pools stints (from any number of races) into one set of figures. Real fuel readings win over estimated
 * ones: when any stint has real ones, estimated stints are left out of the fuel figure. */
export function aggregatePace(stints: Pick<ActualStint, 'avgLapTime' | 'cleanLaps' | 'fuelPerLap' | 'fuelPerLapSource' | 'laps'>[]): PaceFigures {
  let timeSum = 0;
  let cleanLaps = 0;
  for (const s of stints) {
    if (s.avgLapTime === null || s.cleanLaps === 0) continue;
    timeSum += s.avgLapTime * s.cleanLaps;
    cleanLaps += s.cleanLaps;
  }
  const withFuel = stints.filter((s) => s.fuelPerLap !== null && s.laps > 0);
  const real = withFuel.filter((s) => s.fuelPerLapSource === 'real');
  const used = real.length > 0 ? real : withFuel;
  const fuelLaps = used.reduce((n, s) => n + s.laps, 0);
  const fuelSum = used.reduce((n, s) => n + (s.fuelPerLap as number) * s.laps, 0);
  return {
    lapTime: cleanLaps > 0 ? round(timeSum / cleanLaps, 3) : null,
    cleanLaps,
    fuelPerLap: fuelLaps > 0 ? round(fuelSum / fuelLaps, 3) : null,
    fuelPerLapSource: used.length === 0 ? null : real.length > 0 ? 'real' : 'estimated',
    laps: stints.reduce((n, s) => n + s.laps, 0),
  };
}

// --- the end of the race -------------------------------------------------------------------------------

/** What the server remembers about the end of a team's race (stored with the status). */
export interface RaceEnd {
  subSessionId: number;
  sessionNum: number;
  /** Session clock when the race clock was first seen at zero, and the lap the car was on then. */
  clockOutSessionTime: number;
  clockOutLap: number;
  /** Set once the car is past its finish: from then on the team's live data is ignored. */
  finishedAt: string | null;
}

export interface RaceEndInput {
  subSessionId: number;
  sessionNum: number;
  isRace: boolean;
  sessionTime: number;
  timeRemain: number | null;
  lapsTotal: number | null;
  /** The lap the car is on. */
  lap: number;
  bestLapTime: number | null;
  lastLapTime: number | null;
}

/** A lap time to wait with when the app has none yet. */
const FALLBACK_LAP_SECONDS = 180;

/** Decides whether a post comes after the team's race is over, and what to remember. The race is over when:
 * - a lap-limited race: the car is past the last lap;
 * - a timed race: after the clock ran out, the car has started a second lap (the lap it was on can end with
 *   the white flag, the next one always with the chequered flag), or the clock ran out so long ago that the
 *   car would have finished even with a slow last lap (2.5 laps, at least 5 minutes): it is in the garage.
 * The post that shows the end is still stored (its laps are the last of the race); everything after it is
 * ignored, from any session, until a race starts in another race instance (a new race with the same team). */
export function raceEndStep(prev: RaceEnd | null, input: RaceEndInput, now: Date): { ignore: boolean; next: RaceEnd | null } {
  let current = prev;
  if (current?.finishedAt) {
    if (!(input.isRace && input.subSessionId !== current.subSessionId)) return { ignore: true, next: current };
    current = null;
  }
  if (!input.isRace) return { ignore: false, next: current };
  if (current && (current.subSessionId !== input.subSessionId || current.sessionNum !== input.sessionNum)) current = null;

  if (!current && input.timeRemain !== null && input.timeRemain <= 0) {
    current = { subSessionId: input.subSessionId, sessionNum: input.sessionNum, clockOutSessionTime: input.sessionTime, clockOutLap: input.lap, finishedAt: null };
  }
  const lapSeconds = input.bestLapTime ?? input.lastLapTime ?? FALLBACK_LAP_SECONDS;
  const lapsDone = input.lapsTotal !== null && input.lapsTotal > 0 && input.lap > input.lapsTotal;
  const timeDone =
    current !== null &&
    (input.lap >= current.clockOutLap + 2 || input.sessionTime - current.clockOutSessionTime > Math.max(300, 2.5 * lapSeconds));
  if (!lapsDone && !timeDone) return { ignore: false, next: current };
  return {
    ignore: false,
    next: {
      ...(current ?? { subSessionId: input.subSessionId, sessionNum: input.sessionNum, clockOutSessionTime: input.sessionTime, clockOutLap: input.lap }),
      finishedAt: now.toISOString(),
    },
  };
}

// --- the latest status for a teammate's overlay -----------------------------------------------------

/** A stored status older than this (seconds) is not offered to the overlays any more. */
export const OVERLAY_STATE_MAX_AGE_SECONDS = 60;

export interface OverlayState {
  receivedAt: Date;
  /** Seconds since the server stored it, by the server's clock. */
  ageSeconds: number;
  /** The stored snapshot, exactly as the app sent it (without its laps). */
  state: Record<string, unknown>;
}

/** The latest status as a teammate's overlay may read it: only when it comes from a driving reporter (the
 * driver's own sim, so the fuel is real) and is fresh. Null otherwise. */
export function overlayState(
  stored: { snapshot: Record<string, unknown>; receivedAt: Date; reporterDriving: boolean } | null,
  nowMs: number,
): OverlayState | null {
  if (!stored || !stored.reporterDriving) return null;
  const ageSeconds = Math.max(0, Math.round(((nowMs - stored.receivedAt.getTime()) / 1000) * 10) / 10);
  if (ageSeconds > OVERLAY_STATE_MAX_AGE_SECONDS) return null;
  return { receivedAt: stored.receivedAt, ageSeconds, state: stored.snapshot };
}

// --- request rate ----------------------------------------------------------------------------------

/** A token bucket per key: `burst` requests at once, refilled at `perSecond`. In memory, so per backend
 * process (there is one). */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly perSecond: number,
    private readonly burst: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** True when the request may go ahead (and uses up one token). */
  take(key: string): boolean {
    const now = this.now();
    const bucket = this.buckets.get(key) ?? { tokens: this.burst, at: now };
    const tokens = Math.min(this.burst, bucket.tokens + ((now - bucket.at) / 1000) * this.perSecond);
    if (tokens < 1) {
      this.buckets.set(key, { tokens, at: now });
      return false;
    }
    this.buckets.set(key, { tokens: tokens - 1, at: now });
    // Keep the map small: full buckets carry no information.
    if (this.buckets.size > 1000) {
      for (const [k, b] of this.buckets) if (b.tokens >= this.burst - 1) this.buckets.delete(k);
    }
    return true;
  }
}

/** Calls `fire(key)` at most once per `intervalMs` per key; a call inside the interval is not lost but
 * delivered once at its end (so the last update always arrives). */
export class Throttle {
  private readonly last = new Map<string, number>();
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly intervalMs: number,
    private readonly fire: (key: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  call(key: string): void {
    if (this.pending.has(key)) return;
    const wait = (this.last.get(key) ?? -Infinity) + this.intervalMs - this.now();
    if (wait <= 0) {
      this.last.set(key, this.now());
      this.fire(key);
      return;
    }
    this.pending.set(
      key,
      setTimeout(() => {
        this.pending.delete(key);
        this.last.set(key, this.now());
        this.fire(key);
      }, wait),
    );
  }

  /** Stops pending deliveries (on shutdown). */
  clear(): void {
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }
}
