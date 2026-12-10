import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  aggregatePace,
  autoStartStint,
  decideCar,
  deriveStints,
  raceEndStep,
  type RaceEndInput,
  overlayState,
  RateLimiter,
  shouldReplaceLap,
  shouldReplaceStatus,
  STATUS_TAKEOVER_MS,
  Throttle,
  type TelemetryLapRow,
} from './telemetry-rules.js';

describe('shouldReplaceLap', () => {
  it('lets a driving reporter replace a copy from someone watching (real fuel beats estimated)', () => {
    expect(shouldReplaceLap({ reporterDriving: false }, { reporterDriving: true })).toBe(true);
  });

  it('keeps the stored copy for a retry or a worse copy', () => {
    expect(shouldReplaceLap({ reporterDriving: true }, { reporterDriving: true })).toBe(false);
    expect(shouldReplaceLap({ reporterDriving: true }, { reporterDriving: false })).toBe(false);
    expect(shouldReplaceLap({ reporterDriving: false }, { reporterDriving: false })).toBe(false);
  });
});

describe('shouldReplaceStatus', () => {
  const now = new Date('2026-12-01T20:00:00Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it('always takes the first status and a driving reporter', () => {
    expect(shouldReplaceStatus(null, { reporterDriving: false }, now)).toBe(true);
    expect(shouldReplaceStatus({ reporterDriving: true, receivedAt: ago(1000) }, { reporterDriving: true }, now)).toBe(true);
  });

  it('lets a watcher replace a watcher', () => {
    expect(shouldReplaceStatus({ reporterDriving: false, receivedAt: ago(1000) }, { reporterDriving: false }, now)).toBe(true);
  });

  it('does not let a watcher replace a driver who is still sending', () => {
    expect(shouldReplaceStatus({ reporterDriving: true, receivedAt: ago(5000) }, { reporterDriving: false }, now)).toBe(false);
    expect(shouldReplaceStatus({ reporterDriving: true, receivedAt: ago(STATUS_TAKEOVER_MS) }, { reporterDriving: false }, now)).toBe(false);
  });

  it('lets a reporter update their own status at once, also after getting out of the car', () => {
    const driverBefore = { reporterDriving: true, reporterCustId: 42, receivedAt: ago(5000) };
    expect(shouldReplaceStatus(driverBefore, { reporterDriving: false, reporterCustId: 42 }, now)).toBe(true);
    expect(shouldReplaceStatus(driverBefore, { reporterDriving: false, reporterCustId: 43 }, now)).toBe(false);
    expect(shouldReplaceStatus({ ...driverBefore, reporterCustId: null }, { reporterDriving: false, reporterCustId: null }, now)).toBe(false);
  });

  it('lets a watcher take over once the driver has been quiet for 15 s', () => {
    expect(shouldReplaceStatus({ reporterDriving: true, receivedAt: ago(STATUS_TAKEOVER_MS + 1) }, { reporterDriving: false }, now)).toBe(true);
  });
});

describe('decideCar', () => {
  const anchor = { subSessionId: 100, carIdx: 9, setByDriver: false };

  it('takes the first car of a race instance, and a new race instance starts over', () => {
    expect(decideCar(null, { subSessionId: 100, carIdx: 9, driving: false })).toBe('set');
    expect(decideCar(anchor, { subSessionId: 200, carIdx: 4, driving: false })).toBe('set');
  });

  it('accepts the same car', () => {
    expect(decideCar(anchor, { subSessionId: 100, carIdx: 9, driving: false })).toBe('accept');
    expect(decideCar({ ...anchor, setByDriver: true }, { subSessionId: 100, carIdx: 9, driving: true })).toBe('accept');
  });

  it('rejects another car of the same race', () => {
    expect(decideCar(anchor, { subSessionId: 100, carIdx: 4, driving: false })).toBe('reject');
    expect(decideCar({ ...anchor, setByDriver: true }, { subSessionId: 100, carIdx: 4, driving: true })).toBe('reject');
  });

  it('switches to the car of a driving reporter when the first car only came from someone watching', () => {
    expect(decideCar(anchor, { subSessionId: 100, carIdx: 4, driving: true })).toBe('reanchor');
  });
});

describe('deriveStints', () => {
  let sessionTime = 0;
  /** Laps of 100 s unless given; fuel 4 l per lap from a 60 l start unless given. */
  const lap = (n: number, driver: number, extra: Partial<TelemetryLapRow> = {}): TelemetryLapRow => {
    sessionTime = n * 100;
    return {
      lap: n,
      lapTimeSeconds: 100,
      pitLap: false,
      driverCustId: driver,
      driverName: `Driver ${driver}`,
      fuelAtLineLiters: 60 - n * 4,
      fuelSource: 'real',
      sessionTimeSeconds: sessionTime,
      ...extra,
    };
  };

  it('starts a new stint when the driver changes at a stop', () => {
    const laps = [lap(1, 1), lap(2, 1), lap(3, 1, { pitLap: true }), lap(4, 2, { pitLap: true }), lap(5, 2), lap(6, 2)];
    const stints = deriveStints(laps);
    expect(stints.map((s) => [s.driverCustId, s.fromLap, s.toLap, s.laps])).toEqual([
      [1, 1, 3, 3],
      [2, 4, 6, 3],
    ]);
    // the in-lap and out-lap of the driver change are not stops inside a stint
    expect(stints.map((s) => s.pitStops)).toEqual([0, 0]);
  });

  it('starts a new stint at a refuelling stop even when the same driver goes straight back out', () => {
    // fuel 56, 52, then the stop (in-lap 48, out-lap refuelled to 60), then 56 ...
    const laps = [
      lap(1, 1),
      lap(2, 1),
      lap(3, 1, { pitLap: true }),
      lap(4, 1, { pitLap: true, fuelAtLineLiters: 60 }),
      lap(5, 1, { fuelAtLineLiters: 56 }),
      lap(6, 1, { fuelAtLineLiters: 52 }),
    ];
    const stints = deriveStints(laps);
    expect(stints.map((s) => [s.driverCustId, s.fromLap, s.toLap])).toEqual([
      [1, 1, 3],
      [1, 4, 6],
    ]);
    expect(stints.map((s) => s.pitStops)).toEqual([0, 0]);
    expect(stints[1].fuelPerLap).toBe(4); // the refuel lap is skipped, laps 5 and 6 are real pairs
  });

  it('starts the new stint on the lap where the tank fills when the stop is before the line', () => {
    const laps = [lap(1, 1), lap(2, 1), lap(3, 1, { pitLap: true, fuelAtLineLiters: 60 }), lap(4, 1, { fuelAtLineLiters: 56 })];
    expect(deriveStints(laps).map((s) => [s.fromLap, s.toLap])).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it('splits at a big fuel rise even when no lap around it is flagged as a pit lap', () => {
    const laps = [lap(1, 1), lap(2, 1), lap(3, 1), lap(4, 1, { fuelAtLineLiters: 58 }), lap(5, 1, { fuelAtLineLiters: 54 })];
    expect(deriveStints(laps).map((s) => [s.fromLap, s.toLap])).toEqual([
      [1, 3],
      [4, 5],
    ]);
  });

  it('does not split on a small fuel rise or on estimated fuel outside a stop', () => {
    const small = [lap(1, 1), lap(2, 1), lap(3, 1, { fuelAtLineLiters: 50 }), lap(4, 1, { fuelAtLineLiters: 46 })];
    expect(deriveStints(small)).toHaveLength(1);
    const guessed = [lap(1, 1), lap(2, 1, { fuelSource: 'estimated' }), lap(3, 1, { fuelAtLineLiters: 58, fuelSource: 'estimated' })];
    expect(deriveStints(guessed)).toHaveLength(1);
  });

  it('keeps a trip through the pits without a refuel inside the stint and counts it', () => {
    const laps = [lap(1, 1), lap(2, 1), lap(3, 1, { pitLap: true }), lap(4, 1, { pitLap: true, fuelAtLineLiters: 40 }), lap(5, 1), lap(6, 1)];
    const [stint] = deriveStints(laps);
    expect(stint.laps).toBe(6);
    expect(stint.pitStops).toBe(1);
  });

  it('counts a stop as a new stint when the fuel is unknown', () => {
    const noFuel = { fuelAtLineLiters: null };
    const laps = [lap(1, 1, noFuel), lap(2, 1, noFuel), lap(3, 1, { ...noFuel, pitLap: true }), lap(4, 1, { ...noFuel, pitLap: true }), lap(5, 1, noFuel)];
    expect(deriveStints(laps).map((s) => [s.fromLap, s.toLap])).toEqual([
      [1, 3],
      [4, 5],
    ]);
  });

  it('does not split on the first lap of the race (a start from the pits) or while the stop is still going on', () => {
    expect(deriveStints([lap(1, 1, { pitLap: true }), lap(2, 1)])).toHaveLength(1);
    expect(deriveStints([lap(1, 1), lap(2, 1), lap(3, 1, { pitLap: true })])).toHaveLength(1); // no refuel seen yet, no lap after
  });

  it('leaves a stop with a driver change to the driver rule (one split, not two)', () => {
    const laps = [lap(1, 1), lap(2, 1), lap(3, 1, { pitLap: true }), lap(4, 2, { pitLap: true, fuelAtLineLiters: 60 }), lap(5, 2, { fuelAtLineLiters: 56 })];
    expect(deriveStints(laps).map((s) => [s.driverCustId, s.fromLap, s.toLap])).toEqual([
      [1, 1, 3],
      [2, 4, 5],
    ]);
  });

  it('also splits on a driver change without a pit lap (an app that joined late)', () => {
    expect(deriveStints([lap(10, 1), lap(11, 1), lap(12, 2), lap(13, 2)]).map((s) => s.driverCustId)).toEqual([1, 2]);
  });

  it('matches drivers by name when the customer id is unknown', () => {
    const laps = [lap(1, 1, { driverCustId: null }), lap(2, 1, { driverCustId: null }), lap(3, 2, { driverCustId: null })];
    expect(deriveStints(laps)).toHaveLength(2);
  });

  it('sorts laps that arrive out of order', () => {
    expect(deriveStints([lap(3, 1), lap(1, 1), lap(2, 1)])[0]).toMatchObject({ fromLap: 1, toLap: 3 });
  });

  it('averages only clean laps: no pit laps, not lap 1, within 107% of the median', () => {
    const laps = [
      lap(1, 1, { lapTimeSeconds: 130 }), // standing start
      lap(2, 1, { lapTimeSeconds: 100 }),
      lap(3, 1, { lapTimeSeconds: 102 }),
      lap(4, 1, { lapTimeSeconds: 140 }), // yellow
      lap(5, 1, { lapTimeSeconds: 101 }),
      lap(6, 1, { lapTimeSeconds: 160, pitLap: true }),
      lap(7, 1, { lapTimeSeconds: null }), // not fully seen
    ];
    const [stint] = deriveStints(laps);
    expect(stint.avgLapTime).toBe(101);
    expect(stint.cleanLaps).toBe(3);
  });

  it('takes fuel per lap from consecutive real readings, skipping laps with a refuel', () => {
    const laps = [lap(1, 1), lap(2, 1), lap(3, 1), lap(4, 1, { pitLap: true, fuelAtLineLiters: 80 }), lap(5, 1, { fuelAtLineLiters: 76 })];
    const [stint] = deriveStints(laps);
    expect(stint.fuelPerLap).toBe(4);
    expect(stint.fuelPerLapSource).toBe('real');
  });

  it('falls back to estimated readings and says so', () => {
    const laps = [1, 2, 3].map((n) => lap(n, 1, { fuelSource: 'estimated', fuelAtLineLiters: 60 - n * 5 }));
    const [stint] = deriveStints(laps);
    expect(stint.fuelPerLap).toBe(5);
    expect(stint.fuelPerLapSource).toBe('estimated');
  });

  it('ignores estimated readings when the stint has real ones', () => {
    const laps = [lap(1, 1), lap(2, 1), lap(3, 1, { fuelSource: 'estimated', fuelAtLineLiters: 20 })];
    expect(deriveStints(laps)[0].fuelPerLap).toBe(4); // only 1 -> 2 is a real pair
  });

  it('has no fuel per lap without two readings', () => {
    const [stint] = deriveStints([lap(1, 1, { fuelAtLineLiters: null })]);
    expect(stint.fuelPerLap).toBeNull();
    expect(stint.fuelPerLapSource).toBeNull();
  });

  it('gives the session time the stint started: the end of the lap before, else its first lap minus its time', () => {
    const stints = deriveStints([lap(1, 1), lap(2, 1), lap(3, 2)]);
    expect(stints[0].startSessionTime).toBe(0); // 100 - 100
    expect(stints[1].startSessionTime).toBe(200); // lap 2 ended at 200
    expect(stints[1].endSessionTime).toBe(300);
  });

  it('returns nothing for no laps', () => {
    expect(deriveStints([])).toEqual([]);
  });
});

describe('autoStartStint', () => {
  const NOW = 1_000_000_000;
  const stints = [
    { id: 's1', driverUserId: 'anna', started: true, startedAtMs: NOW - 3_000_000 },
    { id: 's2', driverUserId: 'ben', started: false, startedAtMs: null },
    { id: 's3', driverUserId: 'anna', started: false, startedAtMs: null },
  ];
  const input = (over: Partial<Parameters<typeof autoStartStint>[0]> = {}) => ({
    raceMode: true,
    now: { subSessionId: 1, sessionNum: 2, isRace: true, driverCustId: 22 },
    before: { subSessionId: 1, sessionNum: 2, driverCustId: 11 },
    stop: null,
    nowMs: NOW,
    stints,
    userIdOfDriver: 'ben',
    ...over,
  });
  const sameDriverStop = (over: Partial<Parameters<typeof autoStartStint>[0]> = {}) =>
    input({
      now: { subSessionId: 1, sessionNum: 2, isRace: true, driverCustId: 11 },
      stop: { lane: 60, stall: 35 },
      userIdOfDriver: 'anna',
      ...over,
    });
  const startedAgo = (ms: number) => stints.map((s) => (s.id === 's1' ? { ...s, startedAtMs: NOW - ms } : s));

  it('starts the next stint when the driver changes', () => {
    expect(autoStartStint(input())).toEqual({ action: 'start', stintId: 's2', setDriverUserId: null });
  });

  it('puts the driver in the car on the stint when someone else was planned', () => {
    expect(autoStartStint(input({ userIdOfDriver: 'cleo' }))).toEqual({ action: 'start', stintId: 's2', setDriverUserId: 'cleo' });
    expect(autoStartStint(input({ stints: stints.map((s) => (s.id === 's2' ? { ...s, driverUserId: null } : s)) }))).toEqual({
      action: 'start',
      stintId: 's2',
      setDriverUserId: 'ben',
    });
  });

  it('does nothing outside race mode or outside a race session', () => {
    expect(autoStartStint(input({ raceMode: false }))).toBeNull();
    expect(autoStartStint(input({ now: { subSessionId: 1, sessionNum: 2, isRace: false, driverCustId: 22 } }))).toBeNull();
  });

  it('does nothing without a real change of driver or a stop, in the same session', () => {
    expect(autoStartStint(input({ before: null }))).toBeNull();
    expect(autoStartStint(input({ before: { subSessionId: 1, sessionNum: 2, driverCustId: 22 } }))).toBeNull();
    expect(autoStartStint(input({ before: { subSessionId: 1, sessionNum: 1, driverCustId: 11 } }))).toBeNull(); // practice -> race
    expect(autoStartStint(input({ before: { subSessionId: 1, sessionNum: 2, driverCustId: null } }))).toBeNull();
  });

  it('does not guess a driver that is not on the roster', () => {
    expect(autoStartStint(input({ userIdOfDriver: null }))).toBeNull();
  });

  it('never starts a stint twice and does nothing after the last stint', () => {
    expect(autoStartStint(input({ stints: stints.map((s) => ({ ...s, started: s.id !== 's3' })), userIdOfDriver: 'anna' }))).toEqual({
      action: 'start',
      stintId: 's3',
      setDriverUserId: null,
    });
    expect(autoStartStint(input({ stints: stints.map((s) => ({ ...s, started: true })) }))).toBeNull();
  });

  it('starts the first stint when none has started and a driver takes over from someone else', () => {
    expect(
      autoStartStint(input({ stints: stints.map((s) => ({ ...s, started: false, startedAtMs: null })), userIdOfDriver: 'anna' })),
    ).toEqual({ action: 'start', stintId: 's1', setDriverUserId: null });
  });

  it('starts the next stint when the same driver comes out of a timed stop and it is his', () => {
    expect(autoStartStint(sameDriverStop({ stints: stints.map((s) => (s.id === 's2' ? { ...s, driverUserId: 'anna' } : s)) }))).toEqual({
      action: 'start',
      stintId: 's2',
      setDriverUserId: null,
    });
  });

  it('adds a stint for him after the running one when the same driver stays in for a later tank', () => {
    expect(autoStartStint(sameDriverStop())).toEqual({ action: 'insert', stintId: 's1', setDriverUserId: 'anna' });
    // also when the running stint was the last one planned
    expect(autoStartStint(sameDriverStop({ stints: stints.map((s) => ({ ...s, started: true, startedAtMs: NOW - 3_000_000 })) }))).toEqual({
      action: 'insert',
      stintId: 's3',
      setDriverUserId: 'anna',
    });
  });

  it('starts the running stint over when the stop comes in its first minutes', () => {
    expect(autoStartStint(sameDriverStop({ stints: startedAgo(2 * 60_000) }))).toEqual({ action: 'restart', stintId: 's1', setDriverUserId: null });
    expect(autoStartStint(sameDriverStop({ stints: startedAgo(4.9 * 60_000) }))?.action).toBe('restart');
    expect(autoStartStint(sameDriverStop({ stints: startedAgo(5.1 * 60_000) }))?.action).toBe('insert');
  });

  it('adds a stint instead of restarting when the running stint is planned for someone else', () => {
    expect(autoStartStint(sameDriverStop({ userIdOfDriver: 'cleo', stints: startedAgo(2 * 60_000) }))).toEqual({
      action: 'insert',
      stintId: 's1',
      setDriverUserId: 'cleo',
    });
  });

  it('never restarts or inserts after a change of driver: the next stint gets the new driver', () => {
    expect(autoStartStint(input({ userIdOfDriver: 'anna' }))).toEqual({ action: 'start', stintId: 's2', setDriverUserId: 'anna' });
    expect(autoStartStint(input({ userIdOfDriver: 'anna', stints: stints.map((s) => ({ ...s, started: true })) }))).toBeNull();
  });

  it('ignores a drive-through, a status without a new stop, and a stop with no stint running', () => {
    expect(autoStartStint(sameDriverStop({ stop: { lane: 25, stall: 0 } }))).toBeNull();
    expect(autoStartStint(sameDriverStop({ stop: null }))).toBeNull();
    expect(autoStartStint(sameDriverStop({ stints: stints.map((s) => ({ ...s, started: false, startedAtMs: null })) }))).toBeNull();
  });

  it('does not act a second time for the stop a driver change already started a stint in', () => {
    expect(autoStartStint(sameDriverStop({ stints: startedAgo(30_000) }))).toBeNull();
    expect(autoStartStint(sameDriverStop({ stints: startedAgo(200_000) }))).not.toBeNull();
  });
});

describe('raceEndStep', () => {
  const NOW = new Date('2026-12-10T20:00:00Z');
  const race = (extra: Partial<RaceEndInput> = {}): RaceEndInput => ({
    subSessionId: 500,
    sessionNum: 2,
    isRace: true,
    sessionTime: 10_000,
    timeRemain: 600,
    lapsTotal: null,
    lap: 80,
    bestLapTime: 120,
    lastLapTime: 121,
    ...extra,
  });

  it('keeps taking data while the clock runs', () => {
    expect(raceEndStep(null, race(), NOW)).toEqual({ ignore: false, next: null });
  });

  it('remembers when the clock ran out and still takes the last laps', () => {
    const out = raceEndStep(null, race({ timeRemain: 0, lap: 85 }), NOW);
    expect(out).toEqual({ ignore: false, next: { subSessionId: 500, sessionNum: 2, clockOutSessionTime: 10_000, clockOutLap: 85, finishedAt: null } });
    // the white flag lap after it
    const white = raceEndStep(out.next, race({ timeRemain: 0, lap: 86, sessionTime: 10_100 }), NOW);
    expect(white.ignore).toBe(false);
    expect(white.next?.finishedAt).toBeNull();
  });

  it('ends the race when the car starts a second lap after the clock ran out, then ignores everything', () => {
    const clockOut = raceEndStep(null, race({ timeRemain: 0, lap: 85 }), NOW).next;
    const end = raceEndStep(clockOut, race({ timeRemain: 0, lap: 87, sessionTime: 10_200 }), NOW);
    expect(end.ignore).toBe(false); // the post that shows the finish is still stored
    expect(end.next?.finishedAt).toBe(NOW.toISOString());
    expect(raceEndStep(end.next, race({ timeRemain: 0, lap: 87, sessionTime: 10_300 }), NOW).ignore).toBe(true);
    // a practice or another session afterwards: ignored too
    expect(raceEndStep(end.next, race({ isRace: false, sessionNum: 3 }), NOW).ignore).toBe(true);
    expect(raceEndStep(end.next, race({ isRace: false, subSessionId: 900 }), NOW).ignore).toBe(true);
  });

  it('ends the race when the car stays off track long after the clock ran out (garage)', () => {
    const clockOut = raceEndStep(null, race({ timeRemain: 0, lap: 85 }), NOW).next;
    // 2.5 laps of 120 s = 300 s
    expect(raceEndStep(clockOut, race({ timeRemain: 0, lap: 86, sessionTime: 10_290 }), NOW).next?.finishedAt).toBeNull();
    expect(raceEndStep(clockOut, race({ timeRemain: 0, lap: 86, sessionTime: 10_310 }), NOW).next?.finishedAt).toBe(NOW.toISOString());
  });

  it('waits longer with slow laps', () => {
    const clockOut = raceEndStep(null, race({ timeRemain: 0, lap: 85, bestLapTime: 480 }), NOW).next;
    expect(raceEndStep(clockOut, race({ timeRemain: 0, lap: 86, sessionTime: 11_000, bestLapTime: 480 }), NOW).next?.finishedAt).toBeNull();
  });

  it('ends a lap-limited race after the last lap', () => {
    expect(raceEndStep(null, race({ timeRemain: null, lapsTotal: 30, lap: 30 }), NOW).next).toBeNull();
    expect(raceEndStep(null, race({ timeRemain: null, lapsTotal: 30, lap: 31 }), NOW).next?.finishedAt).toBe(NOW.toISOString());
  });

  it('takes data again when a new race starts in another race instance', () => {
    const over = { subSessionId: 500, sessionNum: 2, clockOutSessionTime: 10_000, clockOutLap: 85, finishedAt: NOW.toISOString() };
    expect(raceEndStep(over, race({ subSessionId: 900, timeRemain: 3600, lap: 1 }), NOW)).toEqual({ ignore: false, next: null });
  });

  it('pays no attention to practice and qualifying', () => {
    expect(raceEndStep(null, race({ isRace: false, timeRemain: 0 }), NOW)).toEqual({ ignore: false, next: null });
  });
});

describe('overlayState', () => {
  const NOW = Date.parse('2026-12-06T18:00:00Z');
  const stored = (secondsAgo: number, reporterDriving = true) => ({
    snapshot: { reporter: { driving: reporterDriving }, status: { fuel: { level: 40 } } },
    receivedAt: new Date(NOW - secondsAgo * 1000),
    reporterDriving,
  });

  it("gives the driver's fresh status with its age from the server clock", () => {
    const result = overlayState(stored(5), NOW);
    expect(result?.ageSeconds).toBe(5);
    expect(result?.state).toEqual(stored(5).snapshot);
    expect(result?.receivedAt.getTime()).toBe(NOW - 5000);
  });

  it('gives nothing for a watcher, an old status or no status', () => {
    expect(overlayState(stored(5, false), NOW)).toBeNull();
    expect(overlayState(stored(61), NOW)).toBeNull();
    expect(overlayState(null, NOW)).toBeNull();
  });

  it('still gives a status exactly at the age limit, and never a negative age', () => {
    expect(overlayState(stored(60), NOW)).not.toBeNull();
    expect(overlayState(stored(-2), NOW)?.ageSeconds).toBe(0);
  });
});

describe('aggregatePace', () => {
  const stint = (avgLapTime: number | null, cleanLaps: number, fuelPerLap: number | null, fuelPerLapSource: 'real' | 'estimated' | null, laps: number) => ({
    avgLapTime,
    cleanLaps,
    fuelPerLap,
    fuelPerLapSource,
    laps,
  });

  it('weights lap time by clean laps and fuel by stint laps', () => {
    const pace = aggregatePace([stint(100, 30, 4, 'real', 32), stint(103, 10, 5, 'real', 8)]);
    expect(pace.lapTime).toBe(100.75); // (100*30 + 103*10) / 40
    expect(pace.fuelPerLap).toBe(4.2); // (4*32 + 5*8) / 40
    expect(pace.fuelPerLapSource).toBe('real');
    expect(pace.cleanLaps).toBe(40);
    expect(pace.laps).toBe(40);
  });

  it('leaves estimated fuel out when there are real readings', () => {
    expect(aggregatePace([stint(100, 10, 4, 'real', 10), stint(100, 10, 9, 'estimated', 10)]).fuelPerLap).toBe(4);
  });

  it('uses estimated fuel when that is all there is, and says so', () => {
    const pace = aggregatePace([stint(100, 10, 6, 'estimated', 10)]);
    expect(pace.fuelPerLap).toBe(6);
    expect(pace.fuelPerLapSource).toBe('estimated');
  });

  it('has no figures without data', () => {
    expect(aggregatePace([])).toEqual({ lapTime: null, cleanLaps: 0, fuelPerLap: null, fuelPerLapSource: null, laps: 0 });
    expect(aggregatePace([stint(null, 0, null, null, 3)]).lapTime).toBeNull();
  });
});

describe('RateLimiter', () => {
  it('allows a burst, then refills at the rate', () => {
    let now = 0;
    const limiter = new RateLimiter(5, 10, () => now);
    for (let i = 0; i < 10; i += 1) expect(limiter.take('t')).toBe(true);
    expect(limiter.take('t')).toBe(false);
    now = 200; // one token back
    expect(limiter.take('t')).toBe(true);
    expect(limiter.take('t')).toBe(false);
  });

  it('keeps keys apart', () => {
    const limiter = new RateLimiter(1, 1, () => 0);
    expect(limiter.take('a')).toBe(true);
    expect(limiter.take('b')).toBe(true);
    expect(limiter.take('a')).toBe(false);
  });
});

describe('Throttle', () => {
  afterEach(() => vi.useRealTimers());

  it('fires at once, then at most once per interval, delivering the last call at the end', () => {
    vi.useFakeTimers();
    const fired: string[] = [];
    const throttle = new Throttle(1000, (key) => fired.push(key), () => Date.now());
    throttle.call('team');
    throttle.call('team');
    throttle.call('team');
    expect(fired).toEqual(['team']);
    vi.advanceTimersByTime(999);
    expect(fired).toEqual(['team']);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual(['team', 'team']);
    vi.advanceTimersByTime(5000);
    expect(fired).toEqual(['team', 'team']); // nothing left over
  });

  it('keeps teams apart', () => {
    const fired: string[] = [];
    const throttle = new Throttle(1000, (key) => fired.push(key), () => 0);
    throttle.call('a');
    throttle.call('b');
    expect(fired).toEqual(['a', 'b']);
    throttle.clear();
  });
});
