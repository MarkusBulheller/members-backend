import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, type Relation, Unique } from 'typeorm';
import { EventTeam } from '../event-team.entity.js';

/** One completed lap of a team's car, as sent live by the W2W Overlays desktop app. A lap is unique per
 * team, race instance (subsession), session within it and lap number; when several team members send the
 * same lap, the copy from the one driving wins (see shouldReplaceLap). Kept after the race: earlier laps
 * with the same car and track give the pace for later events. */
@Entity('event_team_telemetry_laps')
@Unique('uq_event_team_telemetry_laps_lap', ['eventTeamId', 'subsessionId', 'sessionNum', 'lap'])
export class EventTeamTelemetryLap {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => EventTeam, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'event_team_id' })
  eventTeam?: Relation<EventTeam>;

  @Index('idx_event_team_telemetry_laps_event_team_id')
  @Column({ name: 'event_team_id' })
  eventTeamId: string;

  /** bigint: read back as a string. */
  @Column({ name: 'subsession_id', type: 'bigint' })
  subsessionId: string;

  @Column({ name: 'session_num', type: 'int' })
  sessionNum: number;

  @Column({ type: 'int' })
  lap: number;

  /** The car (iRacing car index) the lap is about; one team car per race instance. */
  @Column({ name: 'car_idx', type: 'int', default: -1 })
  carIdx: number;

  @Column({ name: 'lap_time_seconds', type: 'numeric', precision: 8, scale: 3, nullable: true })
  lapTimeSeconds: string | null;

  @Column({ name: 'pit_lap', type: 'boolean', default: false })
  pitLap: boolean;

  @Column({ name: 'driver_cust_id', type: 'int', nullable: true })
  driverCustId: number | null;

  @Column({ name: 'driver_name', type: 'varchar', length: 100, default: '' })
  driverName: string;

  @Column({ name: 'fuel_at_line_liters', type: 'numeric', precision: 7, scale: 2, nullable: true })
  fuelAtLineLiters: string | null;

  @Column({ name: 'fuel_source', type: 'varchar', length: 10, nullable: true })
  fuelSource: 'real' | 'estimated' | null;

  @Column({ type: 'int', default: 0 })
  position: number;

  @Column({ name: 'class_position', type: 'int', default: 0 })
  classPosition: number;

  @Column({ name: 'session_time_seconds', type: 'numeric', precision: 10, scale: 3, default: 0 })
  sessionTimeSeconds: string;

  @Column({ name: 'reporter_cust_id', type: 'int', nullable: true })
  reporterCustId: number | null;

  @Column({ name: 'reporter_driving', type: 'boolean', default: false })
  reporterDriving: boolean;

  @Column({ name: 'received_at', type: 'timestamptz', default: () => 'now()' })
  receivedAt: Date;
}
