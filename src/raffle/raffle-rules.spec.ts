import { describe, expect, it } from 'vitest';
import {
  buildEntryLines,
  drawWindow,
  drawWinners,
  entriesBefore,
  entriesBetween,
  streakProgress,
  type Adjustment,
  type Participation,
  type WeeklyEvent,
} from './raffle-rules.js';

const day = (n: number) => new Date(Date.UTC(2027, 0, n));
const cycle = { startsAt: new Date(Date.UTC(2027, 0, 1)), endsAt: new Date(Date.UTC(2028, 0, 1)) };

const weekly = (driverProfileId: string, n: number): Participation => ({
  driverProfileId,
  resultId: `${driverProfileId}-result-w${n}`,
  eventId: `w${n}`,
  eventTitle: `Weekly ${n}`,
  kind: 'WEEKLY',
  at: day(n),
});
const special = (driverProfileId: string, n: number): Participation => ({
  driverProfileId,
  resultId: `${driverProfileId}-result-s${n}`,
  eventId: `s${n}`,
  eventTitle: `Special ${n}`,
  kind: 'SPECIAL',
  at: day(n),
});
const weeklyEvents = (count: number): WeeklyEvent[] => Array.from({ length: count }, (_, i) => ({ eventId: `w${i + 1}`, at: day(i + 1) }));
const total = (lines: { entries: number }[] | undefined) => (lines ?? []).reduce((sum, l) => sum + l.entries, 0);

describe('buildEntryLines', () => {
  it('gives 1 entry for a weekly race and 5 for a special event, plus 2 for the first race ever', () => {
    const lines = buildEntryLines([weekly('a', 3), special('a', 10)], weeklyEvents(3), [], cycle).get('a')!;
    expect(lines.map((l) => [l.reason, l.entries])).toEqual([
      ['WEEKLY_RACE', 1],
      ['FIRST_RACE', 2],
      ['SPECIAL_EVENT', 5],
    ]);
    expect(total(lines)).toBe(8);
  });

  it('gives the first-race bonus once, on the earliest race, even when two of them happen the same day', () => {
    const lines = buildEntryLines([weekly('a', 5), weekly('a', 2), special('a', 2)], weeklyEvents(5), [], cycle).get('a')!;
    expect(lines.filter((l) => l.reason === 'FIRST_RACE')).toHaveLength(1);
  });

  it('does not give the first-race bonus in a cycle when the driver raced before it', () => {
    const earlier: Participation = { ...weekly('a', 1), eventId: 'old', at: new Date(Date.UTC(2026, 5, 1)) };
    const lines = buildEntryLines([earlier, weekly('a', 3)], weeklyEvents(3), [], cycle).get('a')!;
    expect(lines.some((l) => l.reason === 'FIRST_RACE')).toBe(false);
    // the earlier race itself is outside this cycle too
    expect(total(lines)).toBe(1);
  });

  describe('several results of one race', () => {
    const second = (p: Participation): Participation => ({ ...p, resultId: `${p.resultId}-other-team` });

    it('gives entries for every result a driver is in', () => {
      const lines = buildEntryLines([weekly('a', 3), second(weekly('a', 3))], weeklyEvents(3), [], cycle).get('a')!;
      expect(lines.filter((l) => l.reason === 'WEEKLY_RACE')).toHaveLength(2);
      expect(lines.filter((l) => l.reason === 'FIRST_RACE')).toHaveLength(1); // the bonus is once per driver
    });

    it('gives the special event entries for every result too', () => {
      const lines = buildEntryLines([special('a', 3), second(special('a', 3))], [], [], cycle).get('a')!;
      expect(total(lines.filter((l) => l.reason === 'SPECIAL_EVENT'))).toBe(10);
    });

    it('counts the same result only once, however many rows say so', () => {
      const lines = buildEntryLines([weekly('a', 3), weekly('a', 3)], weeklyEvents(3), [], cycle).get('a')!;
      expect(lines.filter((l) => l.reason === 'WEEKLY_RACE')).toHaveLength(1);
    });

    it('still counts a streak by races: two results in one race are one step of the streak', () => {
      const races = [1, 2, 3, 4].map((n) => weekly('a', n));
      races.push(second(weekly('a', 2)));
      expect(buildEntryLines(races, weeklyEvents(5), [], cycle).get('a')!.some((l) => l.reason === 'STREAK')).toBe(false);
      races.push(weekly('a', 5));
      expect(buildEntryLines(races, weeklyEvents(5), [], cycle).get('a')!.filter((l) => l.reason === 'STREAK')).toHaveLength(1);
    });

    it('treats a result without an event as the same race when it shares a raceId', () => {
      // week 3 was run by another team of ours too, and that result has no event: same race, so no gap in the streak
      const sibling: Participation = { ...weekly('a', 3), resultId: 'a-unlinked', eventId: 'result:99', raceId: 'w3' };
      const races = [1, 2, 4, 5].map((n) => weekly('a', n));
      races.push(sibling);
      expect(buildEntryLines(races, weeklyEvents(5), [], cycle).get('a')!.filter((l) => l.reason === 'STREAK')).toHaveLength(1);
    });
  });

  it('ignores races outside the cycle window', () => {
    const late: Participation = { ...special('a', 1), at: new Date(Date.UTC(2028, 0, 1)) };
    expect(buildEntryLines([late], [], [], cycle).get('a')).toBeUndefined();
  });

  describe('weekly streak', () => {
    it('gives +1 on every 5th weekly race in a row', () => {
      const races = Array.from({ length: 10 }, (_, i) => weekly('a', i + 1));
      const lines = buildEntryLines(races, weeklyEvents(10), [], cycle).get('a')!;
      const streaks = lines.filter((l) => l.reason === 'STREAK');
      expect(streaks.map((l) => l.eventId)).toEqual(['w5', 'w10']);
      expect(total(lines)).toBe(10 + 2 + 2);
    });

    it('resets when a weekly race is missed', () => {
      // raced 1-4, missed 5, raced 6-9: no run reaches five
      const races = [1, 2, 3, 4, 6, 7, 8, 9].map((n) => weekly('a', n));
      const lines = buildEntryLines(races, weeklyEvents(9), [], cycle).get('a')!;
      expect(lines.some((l) => l.reason === 'STREAK')).toBe(false);
    });

    it('does not break a streak for a weekly slot that was never raced by anyone', () => {
      // w3 is not in the list of raced weekly events (cancelled), so 1,2,4,5,6 are five in a row
      const events = weeklyEvents(6).filter((w) => w.eventId !== 'w3');
      const races = [1, 2, 4, 5, 6].map((n) => weekly('a', n));
      const lines = buildEntryLines(races, events, [], cycle).get('a')!;
      expect(lines.filter((l) => l.reason === 'STREAK')).toHaveLength(1);
    });

    it('does not count special events towards the streak or break it', () => {
      const races = [1, 2, 3, 4, 5].map((n) => weekly('a', n));
      races.push(special('a', 3));
      expect(buildEntryLines(races, weeklyEvents(5), [], cycle).get('a')!.filter((l) => l.reason === 'STREAK')).toHaveLength(1);
    });
  });

  it('adds manual adjustments inside the cycle, with their reason', () => {
    const adjustments: Adjustment[] = [
      { id: 'adj1', driverProfileId: 'a', delta: 3, reason: 'Spotted the whole 24h', effectiveAt: day(20) },
      { id: 'adj2', driverProfileId: 'a', delta: -1, reason: 'Counted twice', effectiveAt: day(21) },
      { id: 'adj3', driverProfileId: 'a', delta: 9, reason: 'Last year', effectiveAt: new Date(Date.UTC(2026, 11, 31)) },
    ];
    const lines = buildEntryLines([], [], adjustments, cycle).get('a')!;
    expect(lines.map((l) => [l.reason, l.entries, l.note])).toEqual([
      ['ADJUSTMENT', 3, 'Spotted the whole 24h'],
      ['ADJUSTMENT', -1, 'Counted twice'],
    ]);
  });
});

describe('entriesBefore', () => {
  const lines = buildEntryLines([weekly('a', 3), special('a', 10)], weeklyEvents(3), [], cycle).get('a')!;

  it('counts only what was earned before the cutoff', () => {
    expect(entriesBefore(lines, day(5))).toBe(3); // weekly 1 + first race 2
    expect(entriesBefore(lines, day(11))).toBe(8);
  });

  it('counts everything without a cutoff and nothing for an unknown driver', () => {
    expect(entriesBefore(lines, null)).toBe(8);
    expect(entriesBefore(undefined, null)).toBe(0);
  });

  it('never goes below zero', () => {
    const negative = buildEntryLines([], [], [{ id: 'x', driverProfileId: 'a', delta: -4, reason: 'Fix', effectiveAt: day(2) }], cycle).get('a');
    expect(entriesBefore(negative, null)).toBe(0);
  });
});

describe('entriesBetween and drawWindow', () => {
  // Anna: weekly 1 (day 1) + first race (day 1) = 3; weekly 40 (day 40, a Jan-Feb quarter later) = 1; weekly 80 = 1
  const far = (n: number) => new Date(Date.UTC(2027, 0, n));
  const races: Participation[] = [weekly('a', 1), { ...weekly('a', 40), at: far(40) }, { ...weekly('a', 80), at: far(80) }];
  const lines = buildEntryLines(races, [], [], cycle).get('a')!;

  it('counts only the entries earned inside the period (from inclusive, to exclusive)', () => {
    expect(entriesBetween(lines, null, null)).toBe(5); // 3 + 1 + 1
    expect(entriesBetween(lines, day(1), far(40))).toBe(3); // weekly 1 + the first-race bonus, not day 40
    expect(entriesBetween(lines, far(40), far(80))).toBe(1); // day 40 included, day 80 not
    expect(entriesBetween(lines, far(80), null)).toBe(1);
    expect(entriesBetween(undefined, null, null)).toBe(0);
  });

  const draws = [
    { kind: 'QUARTERLY' as const, cutoffAt: far(30) },
    { kind: 'QUARTERLY' as const, cutoffAt: far(60) },
    { kind: 'QUARTERLY' as const, cutoffAt: far(90) },
    { kind: 'YEARLY' as const, cutoffAt: far(120) },
  ];

  it('gives each quarterly draw the period since the previous draw, the first one since the start of the year', () => {
    expect(drawWindow(draws, 0, cycle.startsAt)).toEqual({ from: cycle.startsAt, to: far(30) });
    expect(drawWindow(draws, 1, cycle.startsAt)).toEqual({ from: far(30), to: far(60) });
    expect(drawWindow(draws, 2, cycle.startsAt)).toEqual({ from: far(60), to: far(90) });
  });

  it('gives the yearly draw everything since the start of the year', () => {
    expect(drawWindow(draws, 3, cycle.startsAt)).toEqual({ from: cycle.startsAt, to: far(120) });
  });

  it('gives every entry to exactly one quarterly draw, and all of them to the yearly draw', () => {
    const quarterly = [0, 1, 2].map((i) => {
      const w = drawWindow(draws, i, cycle.startsAt);
      return entriesBetween(lines, w.from, w.to);
    });
    const yearly = drawWindow(draws, 3, cycle.startsAt);
    expect(quarterly).toEqual([3, 1, 1]); // day 1 in the first, day 40 in the second, day 80 in the third
    expect(entriesBetween(lines, yearly.from, yearly.to)).toBe(5);
  });
});

describe('streakProgress', () => {
  it('shows how far into the current run of five the driver is', () => {
    const events = weeklyEvents(7);
    expect(streakProgress(new Set(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7']), events, cycle)).toEqual({ current: 2, target: 5, longest: 7 });
    expect(streakProgress(new Set(['w1', 'w2', 'w3']), events, cycle).current).toBe(0); // missed the latest ones
    expect(streakProgress(new Set(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7']), weeklyEvents(8), cycle).current).toBe(0); // missed the 8th
  });
});

describe('drawWinners', () => {
  const pool = [
    { driverProfileId: 'a', entries: 1 },
    { driverProfileId: 'b', entries: 3 },
    { driverProfileId: 'c', entries: 6 },
  ];

  it('weights by entries: a ticket picks the driver whose range it falls in', () => {
    // tickets 0 = a, 1-3 = b, 4-9 = c
    expect(drawWinners(pool, 1, () => 0)).toEqual(['a']);
    expect(drawWinners(pool, 1, () => 3)).toEqual(['b']);
    expect(drawWinners(pool, 1, () => 9)).toEqual(['c']);
  });

  it('never picks the same driver twice and removes the winner from the next place', () => {
    const picks = [9, 0]; // c first; then among a(1) and b(3), ticket 0 is a
    let i = 0;
    expect(drawWinners(pool, 2, () => picks[i++])).toEqual(['c', 'a']);
  });

  it('returns fewer winners than places when the pool runs out', () => {
    expect(drawWinners(pool, 5, () => 0)).toHaveLength(3);
    expect(drawWinners([], 3, () => 0)).toEqual([]);
  });

  it('skips drivers with no entries and anyone excluded', () => {
    const mixed = [...pool, { driverProfileId: 'd', entries: 0 }];
    const winners = drawWinners(mixed, 3, () => 0, new Set(['c']));
    expect(winners.sort()).toEqual(['a', 'b']);
  });

  it('is weighted in practice', () => {
    const wins = { a: 0, b: 0, c: 0 };
    for (let i = 0; i < 6000; i += 1) {
      const [winner] = drawWinners(pool, 1, (n) => Math.floor(Math.random() * n));
      wins[winner as 'a' | 'b' | 'c'] += 1;
    }
    expect(wins.c).toBeGreaterThan(wins.b);
    expect(wins.b).toBeGreaterThan(wins.a);
  });
});
