import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { DriverProfile } from '../drivers/driver-profile.entity.js';
import { EventTeamTelemetryLap } from '../events/telemetry/event-team-telemetry-lap.entity.js';
import { RaceResult } from './race-result.entity.js';
import { buildRaceStory, type RaceStory, type RaceStoryLap } from './race-story.js';
import { buildStintReport, type StintReport } from './stint-report.js';

const num = (value: string | null): number | null => (value === null ? null : Number(value));

/** The race story and the stint report of a result, from the laps the W2W Overlays app sent live during that
 * race (matched by the subsession). Null for races where no app was sending. */
@Injectable()
export class RaceStoryService {
  constructor(
    @InjectRepository(RaceResult) private readonly resultsRepository: Repository<RaceResult>,
    @InjectRepository(EventTeamTelemetryLap) private readonly lapsRepository: Repository<EventTeamTelemetryLap>,
    @InjectRepository(DriverProfile) private readonly profilesRepository: Repository<DriverProfile>,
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
    const laps = await this.raceLaps(result);
    return laps ? buildRaceStory(laps) : null;
  }

  /** Stint by stint and driver by driver, with lap times and fuel: members only (no share-link version). */
  async stintReportByResultId(id: string): Promise<StintReport | null> {
    const result = await this.resultsRepository.findOne({ where: { id }, select: { id: true, subsessionId: true, eventTeamId: true } });
    if (!result) throw new NotFoundException('Race result not found');
    const laps = await this.raceLaps(result);
    const report = laps ? buildStintReport(laps) : null;
    if (!report) return null;
    const custIds = report.drivers.flatMap((d) => (d.driverCustId !== null ? [String(d.driverCustId)] : []));
    if (custIds.length > 0) {
      const profiles = await this.profilesRepository.find({ where: { iracingCustomerId: In(custIds) }, select: { id: true, iracingCustomerId: true } });
      const byCustId = new Map(profiles.map((p) => [p.iracingCustomerId, p.id]));
      for (const d of report.drivers) d.driverProfileId = d.driverCustId !== null ? (byCustId.get(String(d.driverCustId)) ?? null) : null;
    }
    return report;
  }

  /** The laps of the result's race, or null when there are none to use. */
  private async raceLaps(result: Pick<RaceResult, 'subsessionId' | 'eventTeamId'>): Promise<RaceStoryLap[] | null> {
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
    return (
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
        }))
    );
  }
}
