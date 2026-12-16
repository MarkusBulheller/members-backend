import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { IracingAdminTokenService } from './iracing-admin-token.service.js';
import { IracingCarUsageService } from './iracing-car-usage.service.js';
import { IracingPaceWeek } from './iracing-pace-week.entity.js';
import { IracingPaceService } from './iracing-pace.service.js';
import type { IracingSeriesSeason } from './iracing-series-season.entity.js';
import { IracingService } from './iracing.service.js';

/** iRacing access tokens last ten minutes: one run stops well before that. */
const RUN_BUDGET_MS = 8 * 60_000;
/** At least this long per race (three requests each), to stay under iRacing's rate limit. */
const RACE_SPACING_MS = 1200;
/** This many failures in a row mean iRacing is limiting or down: leave the rest for the next run. */
const FAILURES_TO_STOP = 5;
/** A finished week with races that still can't be read after this many passes is given up on. */
const MAX_PASSES = 5;
/** Races of a week's last hours are still being scored for a while. */
const SETTLE_MS = 3 * 3_600_000;

interface PendingWeek {
  season: IracingSeriesSeason;
  raceWeekNum: number;
  startDate: Date;
  weekEnd: Date;
  passes: number;
}

/** Reads the pace figures of every race of a tracked series (this season and the one before) from the first week
 * on, a portion every ten minutes (a season is many thousand races). The hourly car-usage scan covers new races by itself; this fills
 * what was run before. */
@Injectable()
export class IracingPaceCatchUpService {
  private readonly logger = new Logger(IracingPaceCatchUpService.name);
  /** Overridable so specs don't wait. */
  protected spacingMs = RACE_SPACING_MS;

  constructor(
    private readonly carUsageService: IracingCarUsageService,
    private readonly paceService: IracingPaceService,
    private readonly iracingService: IracingService,
    private readonly adminTokenService: IracingAdminTokenService,
    @InjectRepository(IracingPaceWeek) private readonly weeksRepository: Repository<IracingPaceWeek>,
  ) {}

  // Never at :00, and finished before it: the hourly scan must not find the lock taken.
  @Cron('10,20,30,40,50 * * * *')
  async run(): Promise<void> {
    try {
      await this.carUsageService.runExclusive(() => this.catchUp(Date.now() + RUN_BUDGET_MS));
    } catch (error) {
      this.logger.error(`Pace catch-up failed: ${(error as Error).message}`);
    }
  }

  private async pendingWeeks(now: Date): Promise<PendingWeek[]> {
    const seasons = await this.carUsageService.listTrackedAndPreviousSeasons();
    if (seasons.length === 0) return [];
    const stored = await this.weeksRepository.find();
    const byKey = new Map(stored.map((w) => [`${w.seasonId}|${w.raceWeekNum}`, w]));
    return (
      seasons
        .flatMap((season) =>
          this.carUsageService.startedWeeks(season, now).map((week) => {
            const known = byKey.get(`${season.seasonId}|${week.raceWeekNum}`);
            return known?.done ? null : { season, ...week, passes: known?.passes ?? 0 };
          }),
        )
        .filter((w): w is PendingWeek => w !== null)
        // Newest first: that is what people look at.
        .sort((a, b) => b.startDate.getTime() - a.startDate.getTime())
    );
  }

  async catchUp(deadline: number): Promise<void> {
    const weeks = await this.pendingWeeks(new Date());
    if (weeks.length === 0) return;
    const accessToken = await this.adminTokenService.getSystemAccessToken();
    if (!accessToken) return;

    let failuresInARow = 0;
    let stored = 0;
    for (const week of weeks) {
      if (Date.now() >= deadline) break;
      const end = new Date(Math.min(Date.now(), week.weekEnd.getTime()));
      const ids = await this.iracingService.findRaceSubsessions(accessToken, week.season.seriesId, week.raceWeekNum, week.startDate, end);
      if (ids === null) {
        if (++failuresInARow >= FAILURES_TO_STOP) break;
        continue;
      }
      const have = await this.paceService.scannedAmong(ids);
      let failed = 0;
      let cutShort = false;
      for (const id of ids) {
        if (have.has(id)) continue;
        if (Date.now() >= deadline || failuresInARow >= FAILURES_TO_STOP) {
          cutShort = true;
          break;
        }
        const started = Date.now();
        try {
          const raw = await this.iracingService.fetchSubsessionResult(accessToken, id);
          const outcome = raw ? await this.paceService.record(accessToken, week.season.seasonId, week.raceWeekNum, id, raw) : 'failed';
          if (outcome === 'failed') {
            failed += 1;
            failuresInARow += 1;
          } else {
            failuresInARow = 0;
            if (outcome === 'recorded') stored += 1;
          }
        } catch (error) {
          failed += 1;
          failuresInARow += 1;
          this.logger.warn(`Pace of subsession ${id} not stored: ${(error as Error).message}`);
        }
        const wait = this.spacingMs - (Date.now() - started);
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }
      if (!cutShort && Date.now() > week.weekEnd.getTime() + SETTLE_MS) {
        const passes = failed > 0 ? week.passes + 1 : week.passes;
        await this.weeksRepository.save({
          seasonId: week.season.seasonId,
          raceWeekNum: week.raceWeekNum,
          passes,
          done: failed === 0 || passes >= MAX_PASSES,
        });
      }
      if (failuresInARow >= FAILURES_TO_STOP) break;
    }
    if (stored > 0) this.logger.log(`Pace catch-up: ${stored} race(s) stored`);
  }
}
