import { describe, expect, it } from 'vitest';
import type { TelemetryLapRow } from '../events/telemetry/telemetry-rules.js';
import { buildStintReport } from './stint-report.js';

/** Laps of one driver: `times` lap times, fuel going down by `burn` from `startFuel`; the last lap is a pit lap
 * when `pitAtEnd`. Session time runs on from `startAt`. */
function stint(opts: {
  fromLap: number;
  times: number[];
  custId: number;
  name: string;
  startFuel: number;
  burn: number;
  startAt: number;
  pitAtEnd?: boolean;
  /** The out-lap of a stop: it holds pit road time too, and the refuel shows at its line. */
  pitAtStart?: boolean;
  source?: 'real' | 'estimated';
}): TelemetryLapRow[] {
  let clock = opts.startAt;
  return opts.times.map((t, i) => {
    clock += t;
    return {
      lap: opts.fromLap + i,
      lapTimeSeconds: t,
      pitLap: (Boolean(opts.pitAtEnd) && i === opts.times.length - 1) || (Boolean(opts.pitAtStart) && i === 0),
      driverCustId: opts.custId,
      driverName: opts.name,
      fuelAtLineLiters: Math.round((opts.startFuel - opts.burn * (i + 1)) * 1000) / 1000,
      fuelSource: opts.source ?? 'real',
      sessionTimeSeconds: clock,
    };
  });
}

describe('buildStintReport', () => {
  it('is null without laps', () => {
    expect(buildStintReport([])).toBeNull();
  });

  it('reports each stint and each driver against the team', () => {
    // Anna: laps 1-6 at ~100 s, 3.0 l/lap. Ben: laps 7-12 at ~102 s, 3.3 l/lap (fresh tank after the stop).
    const anna = stint({ fromLap: 1, times: [110, 100, 100.4, 99.6, 100, 101], custId: 1, name: 'Anna', startFuel: 60, burn: 3, startAt: 0, pitAtEnd: true });
    const ben = stint({ fromLap: 7, times: [130, 102, 102.2, 101.8, 102, 102], custId: 2, name: 'Ben', startFuel: 90, burn: 3.3, startAt: 610, pitAtStart: true });
    const report = buildStintReport([...anna, ...ben]);
    expect(report?.stints).toHaveLength(2);
    const [s1, s2] = report!.stints;
    expect(s1).toMatchObject({ number: 1, driverName: 'Anna', fromLap: 1, toLap: 6, endedWith: 'driver-change', fuelPerLap: 3, fuelPerLapSource: 'real' });
    expect(s1.bestLapTime).toBe(99.6);
    expect(s1.spread).toBeGreaterThan(0);
    expect(s1.spread).toBeLessThan(0.5);
    expect(s2).toMatchObject({ number: 2, driverName: 'Ben', endedWith: 'finish', fuelPerLap: 3.3 });
    // The out-lap (130 s) is more than 107% of Ben's median: left out of his average.
    expect(s2.avgLapTime).toBe(102);

    const annaRow = report!.drivers.find((d) => d.driverName === 'Anna')!;
    const benRow = report!.drivers.find((d) => d.driverName === 'Ben')!;
    expect(annaRow.lapDelta).toBeLessThan(0);
    expect(benRow.lapDelta).toBeGreaterThan(0);
    expect(annaRow.fuelDelta).toBeLessThan(0);
    expect(benRow.fuelDelta).toBeGreaterThan(0);
    expect(report!.team.laps).toBe(12);
  });

  it('splits a double stint at the refuel and pools the driver over both', () => {
    const first = stint({ fromLap: 1, times: [100, 100, 100, 100], custId: 1, name: 'Anna', startFuel: 40, burn: 3, startAt: 0, pitAtEnd: true });
    const second = stint({ fromLap: 5, times: [120, 100, 100, 100], custId: 1, name: 'Anna', startFuel: 90, burn: 3, startAt: 400, pitAtStart: true });
    const report = buildStintReport([...first, ...second])!;
    expect(report.stints.map((s) => s.endedWith)).toEqual(['refuel', 'finish']);
    expect(report.drivers).toHaveLength(1);
    expect(report.drivers[0]).toMatchObject({ stints: 2, laps: 8, lapDelta: 0, fuelDelta: 0 });
  });

  it('gives no consistency under three clean laps, and no fuel comparison across real and estimated readings', () => {
    const anna = stint({ fromLap: 1, times: [100, 100, 100, 100], custId: 1, name: 'Anna', startFuel: 60, burn: 3, startAt: 0, pitAtEnd: true });
    const ben = stint({ fromLap: 5, times: [100, 101], custId: 2, name: 'Ben', startFuel: 90, burn: 3, startAt: 400, source: 'estimated' });
    const report = buildStintReport([...anna, ...ben])!;
    expect(report.stints[1].spread).toBeNull();
    expect(report.drivers.find((d) => d.driverName === 'Ben')?.fuelDelta).toBeNull();
    expect(report.drivers.find((d) => d.driverName === 'Anna')?.fuelDelta).toBe(0);
  });
});
