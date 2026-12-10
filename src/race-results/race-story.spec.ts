import { describe, expect, it } from 'vitest';
import { buildRaceStory, type RaceStoryLap } from './race-story.js';

/** 100 s laps, 4 l per lap from a 60 l tank unless given. */
const lap = (n: number, driver: number, extra: Partial<RaceStoryLap> = {}): RaceStoryLap => ({
  lap: n,
  lapTimeSeconds: 100,
  pitLap: false,
  driverCustId: driver,
  driverName: `Driver ${driver}`,
  fuelAtLineLiters: 60 - n * 4,
  fuelSource: 'real',
  sessionTimeSeconds: n * 100,
  classPosition: 5,
  ...extra,
});

describe('buildRaceStory', () => {
  it('gives the class place per lap, the stints and a driver change', () => {
    const story = buildRaceStory([
      lap(1, 1, { classPosition: 6 }),
      lap(2, 1, { classPosition: 5 }),
      lap(3, 1, { pitLap: true, classPosition: 7 }),
      lap(4, 2, { pitLap: true, classPosition: 8, fuelAtLineLiters: 60 }),
      lap(5, 2, { classPosition: 6, fuelAtLineLiters: 56 }),
    ]);
    expect(story?.positions).toEqual([
      { lap: 1, classPosition: 6 },
      { lap: 2, classPosition: 5 },
      { lap: 3, classPosition: 7 },
      { lap: 4, classPosition: 8 },
      { lap: 5, classPosition: 6 },
    ]);
    expect(story?.stints).toEqual([
      { driverCustId: 1, driverName: 'Driver 1', fromLap: 1, toLap: 3 },
      { driverCustId: 2, driverName: 'Driver 2', fromLap: 4, toLap: 5 },
    ]);
    expect(story?.stops).toEqual([{ lap: 4, kind: 'driver-change' }]);
    expect([story?.firstLap, story?.lastLap]).toEqual([1, 5]);
  });

  it('marks a refuel with the same driver, and a trip through the pits without one', () => {
    const story = buildRaceStory([
      lap(1, 1),
      lap(2, 1),
      lap(3, 1, { pitLap: true }),
      lap(4, 1, { pitLap: true, fuelAtLineLiters: 60 }),
      lap(5, 1, { fuelAtLineLiters: 56 }),
      lap(6, 1, { pitLap: true, fuelAtLineLiters: 52 }),
      lap(7, 1, { fuelAtLineLiters: 48 }),
      lap(8, 1, { fuelAtLineLiters: 44 }),
    ]);
    expect(story?.stops).toEqual([
      { lap: 4, kind: 'refuel' },
      { lap: 7, kind: 'pit' },
    ]);
    expect(story?.stints.map((s) => [s.fromLap, s.toLap])).toEqual([
      [1, 3],
      [4, 8],
    ]);
  });

  it('carries no lap times or fuel', () => {
    const story = buildRaceStory([lap(1, 1), lap(2, 1)]);
    const text = JSON.stringify(story);
    expect(text).not.toMatch(/lapTime|fuel|sessionTime/i);
  });

  it('leaves out laps without a place and gives nothing when too few are placed', () => {
    expect(buildRaceStory([lap(1, 1, { classPosition: 0 }), lap(2, 1)])).toBeNull();
    expect(buildRaceStory([])).toBeNull();
    const story = buildRaceStory([lap(1, 1, { classPosition: 0 }), lap(2, 1), lap(3, 1, { classPosition: 4 })]);
    expect(story?.positions.map((p) => p.lap)).toEqual([2, 3]);
    expect(story?.firstLap).toBe(1);
  });

  it('does not count starting from the pit lane as a stop', () => {
    const story = buildRaceStory([lap(1, 1, { pitLap: true }), lap(2, 1), lap(3, 1)]);
    expect(story?.stops).toEqual([]);
  });
});
