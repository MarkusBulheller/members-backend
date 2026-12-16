import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** One driver's clean-lap figures from one official race (see iracing-pace-rules). Only the iRating group is
 * kept: no name and no customer id. */
@Entity('iracing_pace_samples')
@Index(['seasonId', 'raceWeekNum'])
export class IracingPaceSample {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'season_id', type: 'int' })
  seasonId: number;

  @Column({ name: 'race_week_num', type: 'int' })
  raceWeekNum: number;

  @Column({ name: 'subsession_id', type: 'int' })
  subsessionId: number;

  @Column({ name: 'car_id', type: 'int' })
  carId: number;

  @Column({ name: 'car_name', type: 'varchar' })
  carName: string;

  @Column({ name: 'car_class', type: 'varchar' })
  carClass: string;

  /** 1600 = iRating 1600 to 1699 going into the race. */
  @Column({ name: 'irating_group', type: 'int' })
  iratingGroup: number;

  @Column({ name: 'race_wet', type: 'boolean' })
  raceWet: boolean;

  @Column({ name: 'race_lap_ms', type: 'int', nullable: true })
  raceLapMs: number | null;

  @Column({ name: 'race_laps', type: 'int', default: 0 })
  raceLaps: number;

  @Column({ name: 'quali_wet', type: 'boolean' })
  qualiWet: boolean;

  @Column({ name: 'quali_lap_ms', type: 'int', nullable: true })
  qualiLapMs: number | null;
}
