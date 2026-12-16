import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, QueryFailedError, Repository } from 'typeorm';
import { normalizeCarClassName, IracingService } from './iracing.service.js';
import { type PaceEntry, paceRows, paceTable, readPaceLaps, readPaceResult } from './iracing-pace-rules.js';
import { IracingPaceSample } from './iracing-pace-sample.entity.js';
import { IracingPaceScannedSubsession } from './iracing-pace-scanned-subsession.entity.js';

const CHUNK = 500;

/** recorded = stored now; no-race = nothing scored to store; failed = could not be read, try again later. */
export type PaceOutcome = 'recorded' | 'no-race' | 'failed';

export interface PaceWeek {
  seasonId: number;
  raceWeekNum: number;
  /** Races the figures come from, and how many of those were wet. */
  races: number;
  wetRaces: number;
  entries: PaceEntry[];
}

/** Collects and answers "what pace does an iRating drive" for the series whose car usage is tracked. */
@Injectable()
export class IracingPaceService {
  private readonly logger = new Logger(IracingPaceService.name);

  constructor(
    @InjectRepository(IracingPaceSample) private readonly samplesRepository: Repository<IracingPaceSample>,
    @InjectRepository(IracingPaceScannedSubsession) private readonly scannedRepository: Repository<IracingPaceScannedSubsession>,
    private readonly iracingService: IracingService,
  ) {}

  /** Which of these races are already stored. */
  async scannedAmong(subsessionIds: number[]): Promise<Set<number>> {
    const found = new Set<number>();
    for (let i = 0; i < subsessionIds.length; i += CHUNK) {
      const rows = await this.scannedRepository.find({ where: { subsessionId: In(subsessionIds.slice(i, i + CHUNK)) } });
      for (const row of rows) found.add(row.subsessionId);
    }
    return found;
  }

  /** Stores one race's figures from its already downloaded result plus the lap charts of the race and of
   * qualifying. */
  async record(accessToken: string, seasonId: number, raceWeekNum: number, subsessionId: number, raw: unknown): Promise<PaceOutcome> {
    const result = readPaceResult(raw, normalizeCarClassName);
    if (!result) return 'no-race';
    const race = await this.iracingService.fetchLapChart(accessToken, subsessionId, result.race.simsessionNumber);
    const quali = result.quali ? await this.iracingService.fetchLapChart(accessToken, subsessionId, result.quali.simsessionNumber) : [];
    // Half a lap chart would store wrong averages for good, so nothing is stored and it is read again later.
    if (!race || !quali) return 'failed';
    const rows = paceRows(result, readPaceLaps(race), readPaceLaps(quali)).map((row) => ({ ...row, seasonId, raceWeekNum, subsessionId }));

    try {
      await this.samplesRepository.manager.transaction(async (manager) => {
        // First: its primary key settles two scans reading the same race.
        await manager.insert(IracingPaceScannedSubsession, { subsessionId, seasonId });
        if (rows.length > 0) await manager.insert(IracingPaceSample, rows);
      });
    } catch (error) {
      if (!(error instanceof QueryFailedError && (error.driverError as { code?: string }).code === '23505')) throw error;
      this.logger.log(`Subsession ${subsessionId} was stored by another scan`);
    }
    return 'recorded';
  }

  async getWeek(seasonId: number, raceWeekNum: number): Promise<PaceWeek> {
    const rows = await this.samplesRepository.find({ where: { seasonId, raceWeekNum } });
    const races = (list: typeof rows) => new Set(list.map((r) => r.subsessionId)).size;
    return { seasonId, raceWeekNum, races: races(rows), wetRaces: races(rows.filter((r) => r.raceWet)), entries: paceTable(rows) };
  }
}
