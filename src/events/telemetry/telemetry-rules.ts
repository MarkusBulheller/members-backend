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
  /** Stops in the stint that kept the same driver (a stop with a driver change ends the stint). */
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

/** Splits the laps of one race into the stints that were actually driven: a new stint starts whenever the
 * driver changes (normally at a stop). A stop without a driver change stays in the stint. */
export function deriveStints(laps: TelemetryLapRow[]): ActualStint[] {
  const ordered = [...laps].sort((a, b) => a.lap - b.lap);
  const byLap = new Map(ordered.map((l) => [l.lap, l]));
  const groups: TelemetryLapRow[][] = [];
  for (const lap of ordered) {
    const current = groups[groups.length - 1];
    const previous = current?.[current.length - 1];
    const sameDriver =
      previous !== undefined &&
      (previous.driverCustId !== null && lap.driverCustId !== null
        ? previous.driverCustId === lap.driverCustId
        : previous.driverName === lap.driverName);
    if (current && sameDriver) current.push(lap);
    else groups.push([lap]);
  }

  return groups.map((stintLaps, index) => {
    const first = stintLaps[0];
    const last = stintLaps[stintLaps.length - 1];

    const timed = stintLaps.filter((l) => !l.pitLap && l.lap > 1 && l.lapTimeSeconds !== null).map((l) => l.lapTimeSeconds as number);
    const limit = timed.length > 0 ? median(timed) * CLEAN_LAP_FACTOR : 0;
    const clean = timed.filter((t) => t <= limit);

    let fuelPerLapSource: FuelSource | null = 'real';
    let uses = fuelUses(stintLaps, byLap, 'real');
    if (uses.length === 0) {
      uses = fuelUses(stintLaps, byLap, 'any');
      fuelPerLapSource = uses.length > 0 ? 'estimated' : null;
    }

    // A stop inside the stint: pit laps that are neither at its start (the out-lap after a driver change) nor,
    // when another stint follows, at its end (the in-lap of that driver change). Consecutive pit laps are one stop.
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

export interface AutoStartInput {
  raceMode: boolean;
  /** The status now and the one stored before it (null when there was none). */
  now: { subSessionId: number; sessionNum: number; isRace: boolean; driverCustId: number | null };
  before: { subSessionId: number; sessionNum: number; driverCustId: number | null } | null;
  /** The team's stints in plan order. */
  stints: { id: string; driverUserId: string | null; started: boolean }[];
  /** The member behind an iRacing id (null when the driver is not on the roster). */
  userIdOfDriver: string | null;
}

/** Which stint to mark as started because the driver in the car changed, or null. Only in race mode, only in
 * a race session, only on a real change of driver within the same session, and only when the new driver is
 * the one planned for the next stint: anything else is left to the strategist (the planner shows the
 * mismatch). Never a stint that has started already. */
export function autoStartStint(input: AutoStartInput): string | null {
  const { now, before } = input;
  if (!input.raceMode || !now.isRace || !before) return null;
  if (before.subSessionId !== now.subSessionId || before.sessionNum !== now.sessionNum) return null;
  if (before.driverCustId === null || now.driverCustId === null || before.driverCustId === now.driverCustId) return null;
  if (!input.userIdOfDriver) return null;
  let last = -1;
  input.stints.forEach((s, i) => {
    if (s.started) last = i;
  });
  const next = input.stints[last + 1];
  if (!next || next.started || next.driverUserId !== input.userIdOfDriver) return null;
  return next.id;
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
