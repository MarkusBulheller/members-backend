import { Column, Entity, PrimaryColumn } from 'typeorm';

/** How far the catch-up got with one finished race week. */
@Entity('iracing_pace_weeks')
export class IracingPaceWeek {
  @PrimaryColumn({ name: 'season_id', type: 'int' })
  seasonId: number;

  @PrimaryColumn({ name: 'race_week_num', type: 'int' })
  raceWeekNum: number;

  /** Passes over the week that left only races which could not be read. */
  @Column({ type: 'int', default: 0 })
  passes: number;

  @Column({ type: 'boolean', default: false })
  done: boolean;
}
