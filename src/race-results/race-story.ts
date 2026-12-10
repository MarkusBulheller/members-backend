import { deriveStints, type TelemetryLapRow } from '../events/telemetry/telemetry-rules.js';

/** One lap the W2W Overlays app sent for the team car, with its place in class at the line (0 = unknown). */
export interface RaceStoryLap extends TelemetryLapRow {
  classPosition: number;
}

export type RaceStoryStopKind = 'driver-change' | 'refuel' | 'pit';

/** The race as a story: where the car was in its class on every lap, who drove when, and where it stopped.
 * Only what the chart needs: no lap times and no fuel, so it can go on a public share link. */
export interface RaceStory {
  /** The car's place in its class at the end of each lap; laps without a known place are left out. */
  positions: { lap: number; classPosition: number }[];
  stints: { driverCustId: number | null; driverName: string; fromLap: number; toLap: number }[];
  /** `lap` is the first lap of what came after the stop. A driver change or a refuel starts a new stint
   * (the same rule as the live view); a trip through the pits without either is a 'pit'. */
  stops: { lap: number; kind: RaceStoryStopKind }[];
  firstLap: number;
  lastLap: number;
}

/** Fewer laps than this with a known class place: not enough for a story. */
const MIN_PLACED_LAPS = 2;

export function buildRaceStory(laps: RaceStoryLap[]): RaceStory | null {
  const ordered = [...laps].sort((a, b) => a.lap - b.lap);
  const positions = ordered.filter((l) => l.classPosition > 0).map((l) => ({ lap: l.lap, classPosition: l.classPosition }));
  if (positions.length < MIN_PLACED_LAPS) return null;

  const stints = deriveStints(ordered);
  const stops: RaceStory['stops'] = [];
  const boundaries = stints.slice(1).map((s) => s.fromLap);
  stints.slice(1).forEach((stint, i) => {
    const before = stints[i];
    const sameDriver =
      before.driverCustId !== null && stint.driverCustId !== null ? before.driverCustId === stint.driverCustId : before.driverName === stint.driverName;
    stops.push({ lap: stint.fromLap, kind: sameDriver ? 'refuel' : 'driver-change' });
  });

  // Trips through the pits that did not start a stint: a run of pit laps in a row that no stint starts in or
  // right after.
  let i = 0;
  while (i < ordered.length) {
    if (!ordered[i].pitLap) {
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < ordered.length && ordered[j + 1].pitLap && ordered[j + 1].lap === ordered[j].lap + 1) j += 1;
    const from = ordered[i].lap;
    const to = ordered[j].lap;
    i = j + 1;
    if (boundaries.some((b) => b >= from && b <= to + 1)) continue;
    if (from === ordered[0].lap) continue; // the race starting from the pit lane is not a stop
    stops.push({ lap: to + 1, kind: 'pit' });
  }
  stops.sort((a, b) => a.lap - b.lap);

  return {
    positions,
    stints: stints.map((s) => ({ driverCustId: s.driverCustId, driverName: s.driverName, fromLap: s.fromLap, toLap: s.toLap })),
    stops,
    firstLap: ordered[0].lap,
    lastLap: ordered[ordered.length - 1].lap,
  };
}
