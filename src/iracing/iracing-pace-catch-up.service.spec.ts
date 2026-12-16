import { describe, expect, it, vi } from 'vitest';
import { IracingPaceCatchUpService } from './iracing-pace-catch-up.service.js';

const DAY = 86_400_000;
const week = (raceWeekNum: number, startedDaysAgo: number) => ({
  raceWeekNum,
  startDate: new Date(Date.now() - startedDaysAgo * DAY),
  weekEnd: new Date(Date.now() - (startedDaysAgo - 7) * DAY),
});

class Quick extends IracingPaceCatchUpService {
  protected override spacingMs = 0;
}

function make(options: { weeks?: ReturnType<typeof week>[]; done?: number[]; ids?: number[] | null; have?: number[]; outcome?: string; passes?: number } = {}) {
  const carUsage = {
    listTrackedAndPreviousSeasons: vi.fn().mockResolvedValue([{ seasonId: 1, seriesId: 100 }]),
    startedWeeks: vi.fn().mockReturnValue(options.weeks ?? [week(0, 20)]),
    runExclusive: vi.fn(),
  };
  const pace = {
    scannedAmong: vi.fn().mockResolvedValue(new Set(options.have ?? [])),
    record: vi.fn().mockResolvedValue(options.outcome ?? 'recorded'),
  };
  const iracing = {
    findRaceSubsessions: vi.fn().mockResolvedValue(options.ids === undefined ? [11, 12] : options.ids),
    fetchSubsessionResult: vi.fn().mockResolvedValue({}),
  };
  const tokens = { getSystemAccessToken: vi.fn().mockResolvedValue('token') };
  const weeks = {
    find: vi.fn().mockResolvedValue([
      ...(options.done ?? []).map((raceWeekNum) => ({ seasonId: 1, raceWeekNum, done: true, passes: 0 })),
      ...(options.passes ? [{ seasonId: 1, raceWeekNum: 0, done: false, passes: options.passes }] : []),
    ]),
    save: vi.fn(),
  };
  const service = new Quick(carUsage as never, pace as never, iracing as never, tokens as never, weeks as never);
  const run = () => service.catchUp(Date.now() + 60_000);
  return { run, pace, iracing, tokens, weeks };
}

describe('IracingPaceCatchUpService', () => {
  it('reads what is missing, newest week first, and marks a finished week done', async () => {
    const { run, pace, iracing, weeks } = make({ weeks: [week(0, 20), week(1, 13)], have: [11] });
    await run();
    expect(iracing.findRaceSubsessions.mock.calls.map((c) => c[2])).toEqual([1, 0]);
    expect(pace.record).toHaveBeenCalledWith('token', 1, 1, 12, {});
    expect(pace.record).not.toHaveBeenCalledWith('token', 1, 1, 11, {});
    expect(weeks.save).toHaveBeenCalledWith({ seasonId: 1, raceWeekNum: 0, passes: 0, done: true });
  });

  it('does not touch iRacing once every week is done', async () => {
    const { run, tokens } = make({ done: [0] });
    await run();
    expect(tokens.getSystemAccessToken).not.toHaveBeenCalled();
  });

  it('never marks the running week done', async () => {
    const { run, weeks } = make({ weeks: [week(0, 2)] });
    await run();
    expect(weeks.save).not.toHaveBeenCalled();
  });

  it('keeps a week open when the search gets no answer', async () => {
    const { run, weeks } = make({ ids: null });
    await run();
    expect(weeks.save).not.toHaveBeenCalled();
  });

  it('counts a pass for races it cannot read and gives up after five', async () => {
    const first = make({ outcome: 'failed' });
    await first.run();
    expect(first.weeks.save).toHaveBeenCalledWith({ seasonId: 1, raceWeekNum: 0, passes: 1, done: false });
    const last = make({ outcome: 'failed', passes: 4 });
    await last.run();
    expect(last.weeks.save).toHaveBeenCalledWith({ seasonId: 1, raceWeekNum: 0, passes: 5, done: true });
  });

  it('stops after five failures in a row and leaves the week open', async () => {
    const { run, iracing, weeks } = make({ ids: [1, 2, 3, 4, 5, 6, 7], outcome: 'failed' });
    await run();
    expect(iracing.fetchSubsessionResult).toHaveBeenCalledTimes(5);
    expect(weeks.save).not.toHaveBeenCalled();
  });
});
