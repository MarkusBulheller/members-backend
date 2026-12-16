/** Rules for "what pace does an iRating drive": which laps count as clean, how one driver's laps become one
 * figure, and how the figures of an iRating group become an average. All lap times are in milliseconds. */

/** A clean lap may be this much slower than the driver's typical one. Wet laps swing far more. */
export const LAP_LIMIT = { dry: 0.03, wet: 0.05 };
/** A driver this far from the typical driver of the group is left out of the group's average. */
export const DRIVER_LIMIT = { dry: 0.05, wet: 0.08 };
/** Clean race laps a driver needs for their average to count. */
export const MIN_RACE_LAPS = 5;
export const IRATING_STEP = 100;

export type SessionKind = 'race' | 'quali';

export interface PaceLap {
  custId: number;
  lapNumber: number;
  /** null = no time. */
  lapTimeMs: number | null;
  /** iRacing flagged the lap: an incident or any other lap event (off track, contact, pitted, ...). */
  flagged: boolean;
}

export interface PaceEntrant {
  custId: number;
  irating: number;
  carId: number;
  carName: string;
  carClass: string;
}

export interface PaceSession {
  simsessionNumber: number;
  wet: boolean;
}

export interface PaceResult {
  race: PaceSession;
  quali: PaceSession | null;
  entrants: PaceEntrant[];
}

export interface PaceRow {
  carId: number;
  carName: string;
  carClass: string;
  iratingGroup: number;
  raceWet: boolean;
  raceLapMs: number | null;
  raceLaps: number;
  qualiWet: boolean;
  qualiLapMs: number | null;
}

export const iratingGroup = (irating: number): number => Math.floor(irating / IRATING_STEP) * IRATING_STEP;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const average = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

/** One driver's average clean lap of a session, or null when there are not enough clean laps. Left out: laps
 * without a time, flagged laps, the first race lap, and laps far off the driver's own typical lap (pit in and
 * out laps, spins, cautions). In qualifying, with only a few laps, "typical" is the best clean one. */
export function driverLap(laps: PaceLap[], kind: SessionKind, wet: boolean): { lapMs: number; laps: number } | null {
  const firstLap = kind === 'race' ? 2 : 1;
  const times = laps
    .filter((lap) => !lap.flagged && lap.lapNumber >= firstLap && lap.lapTimeMs !== null && lap.lapTimeMs > 0)
    .map((lap) => lap.lapTimeMs as number);
  if (times.length === 0) return null;
  const limit = wet ? LAP_LIMIT.wet : LAP_LIMIT.dry;
  const reference = kind === 'race' ? median(times) : Math.min(...times);
  // Far too fast is as suspect as too slow (a cut that went unflagged), but a drying track earns more room.
  const kept = times.filter((t) => t <= reference * (1 + limit) && t >= reference * (1 - 2 * limit));
  if (kept.length < (kind === 'race' ? MIN_RACE_LAPS : 1)) return null;
  return { lapMs: Math.round(average(kept)), laps: kept.length };
}

/** The average of drivers' figures, without those far off the rest. */
export function groupLap(values: number[], wet: boolean): { lapMs: number; count: number } | null {
  if (values.length === 0) return null;
  const typical = median(values);
  const limit = wet ? DRIVER_LIMIT.wet : DRIVER_LIMIT.dry;
  const kept = values.filter((v) => Math.abs(v - typical) <= typical * limit);
  if (kept.length === 0) return null;
  return { lapMs: Math.round(average(kept)), count: kept.length };
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});
const list = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(record) : []);
const positive = (value: unknown): boolean => typeof value === 'number' && value > 0;

/** Rain during the session, or in the two hours before it (the track may still be wet). */
function isWet(session: Record<string, unknown>): boolean {
  const weather = record(session.weather_result);
  return positive(weather.precip_mm) || positive(weather.precip_time_pct) || positive(weather.precip_mm2hr_before_session);
}

/** What the pace figures need from a /results/get answer; null when it has no scored race. Team events list
 * their drivers under each team, with the car on the team. */
export function readPaceResult(raw: unknown, carClassName: (name: string | null) => string): PaceResult | null {
  const sessions = list(record(raw).session_results);
  const named = (name: string) =>
    sessions.find((s) => typeof s.simsession_name === 'string' && s.simsession_name.toUpperCase() === name);
  const session = (s: Record<string, unknown> | undefined): PaceSession | null =>
    s && typeof s.simsession_number === 'number' ? { simsessionNumber: s.simsession_number, wet: isWet(s) } : null;

  const raceRaw = named('RACE');
  const race = session(raceRaw);
  if (!raceRaw || !race) return null;

  const entrants: PaceEntrant[] = [];
  for (const entry of list(raceRaw.results)) {
    const drivers = Array.isArray(entry.driver_results) ? list(entry.driver_results) : [entry];
    for (const driver of drivers) {
      const { cust_id: custId, oldi_rating: irating, ai } = driver;
      const carId = entry.car_id;
      const carName = entry.car_name;
      // oldi_rating is -1 for a driver without a rating yet.
      if (ai === true || typeof custId !== 'number' || typeof irating !== 'number' || irating < 0) continue;
      if (typeof carId !== 'number' || typeof carName !== 'string') continue;
      entrants.push({
        custId,
        irating,
        carId,
        carName,
        carClass: carClassName(typeof entry.car_class_name === 'string' ? entry.car_class_name : null),
      });
    }
  }
  if (entrants.length === 0) return null;
  return { race, quali: session(named('QUALIFY')), entrants };
}

/** Lap rows of /results/lap_chart_data. Lap times come in 1/10,000 s; -1 = none. */
export function readPaceLaps(rows: Record<string, unknown>[]): PaceLap[] {
  return rows
    .filter((row) => typeof row.cust_id === 'number' && typeof row.lap_number === 'number')
    .map((row) => ({
      custId: row.cust_id as number,
      lapNumber: row.lap_number as number,
      lapTimeMs: positive(row.lap_time) ? Math.round((row.lap_time as number) / 10) : null,
      flagged: row.incident === true || (Array.isArray(row.lap_events) && row.lap_events.length > 0),
    }));
}

/** One row per driver of a race who has a race or qualifying figure. No names or ids are kept. */
export function paceRows(result: PaceResult, raceLaps: PaceLap[], qualiLaps: PaceLap[]): PaceRow[] {
  const byDriver = (laps: PaceLap[]) => {
    const map = new Map<number, PaceLap[]>();
    for (const lap of laps) {
      const own = map.get(lap.custId);
      if (own) own.push(lap);
      else map.set(lap.custId, [lap]);
    }
    return map;
  };
  const race = byDriver(raceLaps);
  const quali = byDriver(qualiLaps);
  const qualiWet = result.quali?.wet ?? false;

  return result.entrants.flatMap((entrant) => {
    const raced = driverLap(race.get(entrant.custId) ?? [], 'race', result.race.wet);
    const qualified = driverLap(quali.get(entrant.custId) ?? [], 'quali', qualiWet);
    if (!raced && !qualified) return [];
    return [
      {
        carId: entrant.carId,
        carName: entrant.carName,
        carClass: entrant.carClass,
        iratingGroup: iratingGroup(entrant.irating),
        raceWet: result.race.wet,
        raceLapMs: raced?.lapMs ?? null,
        raceLaps: raced?.laps ?? 0,
        qualiWet,
        qualiLapMs: qualified?.lapMs ?? null,
      },
    ];
  });
}

export interface PaceFigure {
  lapMs: number;
  /** Driver results (one per driver per race) behind the average. */
  count: number;
}

export interface PaceEntry {
  irating: number;
  wet: boolean;
  carClass: string;
  /** null = the whole class. */
  carId: number | null;
  carName: string | null;
  race: PaceFigure | null;
  quali: PaceFigure | null;
}

/** Every figure the page can show for one race week: per dry/wet, iRating group and class, and per car. */
export function paceTable(rows: PaceRow[]): PaceEntry[] {
  interface Bucket {
    irating: number;
    wet: boolean;
    carClass: string;
    carId: number | null;
    carName: string | null;
    race: number[];
    quali: number[];
  }
  const buckets = new Map<string, Bucket>();
  const add = (row: PaceRow, wet: boolean, carId: number | null, kind: SessionKind, lapMs: number) => {
    const key = `${wet}|${row.iratingGroup}|${row.carClass}|${carId ?? ''}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { irating: row.iratingGroup, wet, carClass: row.carClass, carId, carName: carId === null ? null : row.carName, race: [], quali: [] };
      buckets.set(key, bucket);
    }
    bucket[kind].push(lapMs);
  };
  for (const row of rows) {
    for (const carId of [null, row.carId]) {
      if (row.raceLapMs !== null) add(row, row.raceWet, carId, 'race', row.raceLapMs);
      if (row.qualiLapMs !== null) add(row, row.qualiWet, carId, 'quali', row.qualiLapMs);
    }
  }
  return [...buckets.values()].map(({ race, quali, ...bucket }) => ({
    ...bucket,
    race: groupLap(race, bucket.wet),
    quali: groupLap(quali, bucket.wet),
  }));
}
