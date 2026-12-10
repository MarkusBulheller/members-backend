import { aggregatePace, cleanLapTimes, deriveStints, type FuelSource, type TelemetryLapRow } from '../events/telemetry/telemetry-rules.js';

/** How a stint ended: the next stint has another driver, the same driver after a refuel, or the race ended. */
export type StintEnd = 'driver-change' | 'refuel' | 'finish';

export interface StintReportStint {
  number: number;
  driverCustId: number | null;
  driverName: string;
  fromLap: number;
  toLap: number;
  laps: number;
  /** From the start of its first lap to the end of its last, seconds. */
  durationSeconds: number | null;
  /** Average of the clean laps (see cleanLapTimes). */
  avgLapTime: number | null;
  bestLapTime: number | null;
  /** Standard deviation of the clean laps, seconds: lower is more consistent. Null under 3 clean laps. */
  spread: number | null;
  cleanLaps: number;
  fuelPerLap: number | null;
  fuelPerLapSource: FuelSource | null;
  endedWith: StintEnd;
  /** Trips through the pits inside the stint that were no stop (a drive-through, for example). */
  extraPitTrips: number;
}

export interface StintReportDriver {
  driverCustId: number | null;
  driverName: string;
  /** Their driver profile here, when their iRacing id is linked to one (filled in by the service). */
  driverProfileId: string | null;
  stints: number;
  laps: number;
  drivenSeconds: number;
  avgLapTime: number | null;
  bestLapTime: number | null;
  spread: number | null;
  cleanLaps: number;
  fuelPerLap: number | null;
  fuelPerLapSource: FuelSource | null;
  /** Average clean lap minus the team's, seconds (negative = faster). Null without both. */
  lapDelta: number | null;
  /** Fuel per lap against the team's, as a fraction (0.02 = 2% more). Null without both from the same kind of
   * reading (real or estimated). */
  fuelDelta: number | null;
}

/** The race stint by stint and driver by driver, from the laps W2W Overlays sent live. For members only: it
 * has lap times and fuel, unlike the race story on public share links. */
export interface StintReport {
  stints: StintReportStint[];
  drivers: StintReportDriver[];
  team: { avgLapTime: number | null; fuelPerLap: number | null; fuelPerLapSource: FuelSource | null; laps: number };
}

/** Fewer clean laps than this: no spread (two laps say nothing about consistency). */
const MIN_SPREAD_LAPS = 3;

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

function spreadOf(times: number[]): number | null {
  if (times.length < MIN_SPREAD_LAPS) return null;
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  return round(Math.sqrt(times.reduce((a, t) => a + (t - mean) ** 2, 0) / times.length), 3);
}

const driverKey = (s: { driverCustId: number | null; driverName: string }) => (s.driverCustId !== null ? `c${s.driverCustId}` : `n${s.driverName}`);

export function buildStintReport(laps: TelemetryLapRow[]): StintReport | null {
  const ordered = [...laps].sort((a, b) => a.lap - b.lap);
  if (ordered.length === 0) return null;
  const actual = deriveStints(ordered);
  const lapsOf = (fromLap: number, toLap: number) => ordered.filter((l) => l.lap >= fromLap && l.lap <= toLap);

  const cleanByStint: number[][] = [];
  const stints: StintReportStint[] = actual.map((s, i) => {
    const stintLaps = lapsOf(s.fromLap, s.toLap);
    const clean = cleanLapTimes(stintLaps);
    cleanByStint.push(clean);
    const timed = stintLaps.filter((l) => !l.pitLap && l.lap > 1 && l.lapTimeSeconds !== null).map((l) => l.lapTimeSeconds as number);
    const next = actual[i + 1];
    return {
      number: i + 1,
      driverCustId: s.driverCustId,
      driverName: s.driverName,
      fromLap: s.fromLap,
      toLap: s.toLap,
      laps: s.laps,
      durationSeconds: s.startSessionTime !== null ? round(s.endSessionTime - s.startSessionTime, 1) : null,
      avgLapTime: s.avgLapTime,
      bestLapTime: timed.length > 0 ? Math.min(...timed) : null,
      spread: spreadOf(clean),
      cleanLaps: s.cleanLaps,
      fuelPerLap: s.fuelPerLap,
      fuelPerLapSource: s.fuelPerLapSource,
      endedWith: !next ? 'finish' : driverKey(next) === driverKey(s) ? 'refuel' : 'driver-change',
      extraPitTrips: s.pitStops,
    };
  });

  const teamPace = aggregatePace(actual);
  const groups = new Map<string, number[]>();
  actual.forEach((s, i) => groups.set(driverKey(s), [...(groups.get(driverKey(s)) ?? []), i]));
  const drivers: StintReportDriver[] = [...groups.values()].map((indexes) => {
    const own = indexes.map((i) => actual[i]);
    const pace = aggregatePace(own);
    const bests = indexes.map((i) => stints[i].bestLapTime).filter((t): t is number => t !== null);
    const sameFuelKind = pace.fuelPerLapSource !== null && pace.fuelPerLapSource === teamPace.fuelPerLapSource;
    return {
      driverCustId: own[0].driverCustId,
      driverName: own[0].driverName,
      driverProfileId: null,
      stints: own.length,
      laps: pace.laps,
      drivenSeconds: round(indexes.reduce((n, i) => n + (stints[i].durationSeconds ?? 0), 0), 1),
      avgLapTime: pace.lapTime,
      bestLapTime: bests.length > 0 ? Math.min(...bests) : null,
      spread: spreadOf(indexes.flatMap((i) => cleanByStint[i])),
      cleanLaps: pace.cleanLaps,
      fuelPerLap: pace.fuelPerLap,
      fuelPerLapSource: pace.fuelPerLapSource,
      lapDelta: pace.lapTime !== null && teamPace.lapTime !== null ? round(pace.lapTime - teamPace.lapTime, 3) : null,
      fuelDelta:
        sameFuelKind && pace.fuelPerLap !== null && teamPace.fuelPerLap ? round(pace.fuelPerLap / teamPace.fuelPerLap - 1, 4) : null,
    };
  });
  drivers.sort((a, b) => b.laps - a.laps);

  return {
    stints,
    drivers,
    team: { avgLapTime: teamPace.lapTime, fuelPerLap: teamPace.fuelPerLap, fuelPerLapSource: teamPace.fuelPerLapSource, laps: teamPace.laps },
  };
}
