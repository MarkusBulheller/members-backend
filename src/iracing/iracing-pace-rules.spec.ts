import { describe, expect, it } from 'vitest';
import { driverLap, groupLap, iratingGroup, type PaceLap, paceRows, paceTable, type PaceRow, readPaceLaps, readPaceResult } from './iracing-pace-rules.js';

const lap = (lapNumber: number, lapTimeMs: number | null, flagged = false, custId = 1): PaceLap => ({ custId, lapNumber, lapTimeMs, flagged });
const clean = (times: number[], custId = 1) => times.map((t, i) => lap(i + 2, t, false, custId));

describe('iratingGroup', () => {
  it('puts 1600 to 1699 into 1600', () => {
    expect([1599, 1600, 1699, 1700, 90].map(iratingGroup)).toEqual([1500, 1600, 1600, 1700, 0]);
  });
});

describe('driverLap', () => {
  it('averages the clean laps only', () => {
    const laps = [
      lap(1, 90_000), // first lap
      ...clean([100_000, 100_200, 100_400, 99_800, 99_600]),
      lap(7, 98_000, true), // off track
      lap(8, 125_000), // pit in
      lap(9, null), // no time
    ];
    expect(driverLap(laps, 'race', false)).toEqual({ lapMs: 100_000, laps: 5 });
  });

  it('needs five clean race laps', () => {
    expect(driverLap(clean([100_000, 100_000, 100_000, 100_000]), 'race', false)).toBeNull();
  });

  it('allows wider swings in the wet', () => {
    const laps = clean([100_000, 100_000, 100_000, 100_000, 100_000, 104_000]);
    expect(driverLap(laps, 'race', false)?.laps).toBe(5);
    expect(driverLap(laps, 'race', true)?.laps).toBe(6);
  });

  it('drops a lap that is far too fast', () => {
    expect(driverLap(clean([100_000, 100_000, 100_000, 100_000, 100_000, 80_000]), 'race', false)).toEqual({ lapMs: 100_000, laps: 5 });
  });

  it('counts qualifying from the first lap, against the best one', () => {
    expect(driverLap([lap(1, 100_000), lap(2, 101_000), lap(3, 110_000)], 'quali', false)).toEqual({ lapMs: 100_500, laps: 2 });
    expect(driverLap([lap(1, 100_000, true)], 'quali', false)).toBeNull();
  });
});

describe('groupLap', () => {
  it('leaves out drivers far off the group', () => {
    expect(groupLap([100_000, 101_000, 99_000, 115_000], false)).toEqual({ lapMs: 100_000, count: 3 });
    expect(groupLap([], false)).toBeNull();
  });
});

const rawResult = (over: Record<string, unknown> = {}) => ({
  session_results: [
    { simsession_name: 'PRACTICE', simsession_number: -2, results: [] },
    { simsession_name: 'QUALIFY', simsession_number: -1, weather_result: { precip_mm: 0, precip_time_pct: 0 }, results: [] },
    {
      simsession_name: 'RACE',
      simsession_number: 0,
      weather_result: { precip_mm: 0.4 },
      results: [
        { cust_id: 1, oldi_rating: 1650, car_id: 10, car_name: 'Car A', car_class_name: 'GT3' },
        { cust_id: 2, oldi_rating: -1, car_id: 10, car_name: 'Car A', car_class_name: 'GT3' },
        { car_id: 11, car_name: 'Car B', car_class_name: null, driver_results: [{ cust_id: 3, oldi_rating: 3420 }] },
      ],
    },
  ],
  ...over,
});
const name = (n: string | null) => n ?? 'Unknown';

describe('readPaceResult', () => {
  it('reads drivers of solo and team entries, without unrated ones, and the weather per session', () => {
    const result = readPaceResult(rawResult(), name);
    expect(result?.race).toEqual({ simsessionNumber: 0, wet: true });
    expect(result?.quali).toEqual({ simsessionNumber: -1, wet: false });
    expect(result?.entrants).toEqual([
      { custId: 1, irating: 1650, carId: 10, carName: 'Car A', carClass: 'GT3' },
      { custId: 3, irating: 3420, carId: 11, carName: 'Car B', carClass: 'Unknown' },
    ]);
  });

  it('counts rain before the session as wet', () => {
    const raw = rawResult();
    (raw.session_results[2] as { weather_result: unknown }).weather_result = { precip_mm: 0, precip_time_pct: 0, precip_mm2hr_before_session: 1 };
    expect(readPaceResult(raw, name)?.race.wet).toBe(true);
  });

  it('is null without a scored race', () => {
    expect(readPaceResult({ session_results: [] }, name)).toBeNull();
    expect(readPaceResult(null, name)).toBeNull();
  });
});

describe('readPaceLaps and paceRows', () => {
  it('turns lap chart rows into one row per driver, without names or ids', () => {
    const chart = [
      ...[2, 3, 4, 5, 6].map((n) => ({ cust_id: 1, lap_number: n, lap_time: 1_000_000, incident: false, lap_events: [] })),
      { cust_id: 1, lap_number: 7, lap_time: 900_000, incident: false, lap_events: ['off track'] },
    ];
    const laps = readPaceLaps(chart);
    expect(laps[0]).toEqual({ custId: 1, lapNumber: 2, lapTimeMs: 100_000, flagged: false });
    expect(laps[5].flagged).toBe(true);
    const rows = paceRows(readPaceResult(rawResult(), name)!, laps, readPaceLaps([{ cust_id: 3, lap_number: 1, lap_time: 990_000, lap_events: [] }]));
    expect(rows).toEqual([
      { carId: 10, carName: 'Car A', carClass: 'GT3', iratingGroup: 1600, raceWet: true, raceLapMs: 100_000, raceLaps: 5, qualiWet: false, qualiLapMs: null },
      { carId: 11, carName: 'Car B', carClass: 'Unknown', iratingGroup: 3400, raceWet: true, raceLapMs: null, raceLaps: 0, qualiWet: false, qualiLapMs: 99_000 },
    ]);
  });
});

describe('paceTable', () => {
  const row = (over: Partial<PaceRow>): PaceRow => ({
    carId: 10, carName: 'Car A', carClass: 'GT3', iratingGroup: 1600, raceWet: false, raceLapMs: 100_000, raceLaps: 10, qualiWet: false, qualiLapMs: 99_000, ...over,
  });

  it('averages per class and per car, keeping dry and wet apart', () => {
    const table = paceTable([row({}), row({ carId: 11, carName: 'Car B', raceLapMs: 102_000 }), row({ raceWet: true, raceLapMs: 120_000, qualiLapMs: null })]);
    const find = (wet: boolean, carId: number | null) => table.find((e) => e.wet === wet && e.carId === carId);
    expect(find(false, null)).toMatchObject({ race: { lapMs: 101_000, count: 2 }, quali: { lapMs: 99_000, count: 2 } });
    expect(find(false, 11)).toMatchObject({ carName: 'Car B', race: { lapMs: 102_000, count: 1 } });
    expect(find(true, null)).toMatchObject({ race: { lapMs: 120_000, count: 1 }, quali: null });
  });
});
