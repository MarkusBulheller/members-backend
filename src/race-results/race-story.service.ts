import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EventTeamTelemetryLap } from '../events/telemetry/event-team-telemetry-lap.entity.js';
import { RaceResult } from './race-result.entity.js';
import { buildRaceStory, type RaceStory } from './race-story.js';

const num = (value: string | null): number | null => (value === null ? null : Number(value));

/** The race story of a result, from the laps the W2W Overlays app sent live during that race (matched by the
 * subsession). Null for races where no app was sending. */
@Injectable()
export class RaceStoryService {
  constructor(
    @InjectRepository(RaceResult) private readonly resultsRepository: Repository<RaceResult>,
    @InjectRepository(EventTeamTelemetryLap) private readonly lapsRepository: Repository<EventTeamTelemetryLap>,
  ) {}

  async byResultId(id: string): Promise<RaceStory | null> {
    const result = await this.resultsRepository.findOne({ where: { id }, select: { id: true, subsessionId: true, eventTeamId: true } });
    if (!result) throw new NotFoundException('Race result not found');
    return this.forResult(result);
  }

  async byShareToken(shareToken: string): Promise<RaceStory | null> {
    const result = await this.resultsRepository.findOne({
      where: { shareToken },
      select: { id: true, subsessionId: true, eventTeamId: true },
    });
    if (!result) throw new NotFoundException('Shared result not found');
    return this.forResult(result);
  }

  /** The laps of the result's event team in that subsession. When the result is not linked to an event team,
   * only if exactly one of our teams sent laps for it (two of our cars in one race would be ambiguous). The race
   * is the last session of the subsession with laps (practice and qualifying come before it). */
  async forResult(result: Pick<RaceResult, 'subsessionId' | 'eventTeamId'>): Promise<RaceStory | null> {
    const rows = await this.lapsRepository.find({
      where: { subsessionId: String(result.subsessionId), ...(result.eventTeamId ? { eventTeamId: result.eventTeamId } : {}) },
      select: {
        id: true,
        eventTeamId: true,
        sessionNum: true,
        lap: true,
        lapTimeSeconds: true,
        pitLap: true,
        driverCustId: true,
        driverName: true,
        fuelAtLineLiters: true,
        fuelSource: true,
        sessionTimeSeconds: true,
        classPosition: true,
      },
      order: { lap: 'ASC' },
    });
    if (rows.length === 0) return null;
    if (new Set(rows.map((r) => r.eventTeamId)).size > 1) return null;
    const raceSession = Math.max(...rows.map((r) => r.sessionNum));
    return buildRaceStory(
      rows
        .filter((r) => r.sessionNum === raceSession)
        .map((r) => ({
          lap: r.lap,
          lapTimeSeconds: num(r.lapTimeSeconds),
          pitLap: r.pitLap,
          driverCustId: r.driverCustId,
          driverName: r.driverName,
          fuelAtLineLiters: num(r.fuelAtLineLiters),
          fuelSource: r.fuelSource,
          sessionTimeSeconds: Number(r.sessionTimeSeconds),
          classPosition: r.classPosition,
        })),
    );
  }
}
