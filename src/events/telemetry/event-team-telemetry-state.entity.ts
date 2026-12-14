import { Column, Entity, JoinColumn, OneToOne, PrimaryColumn, type Relation } from 'typeorm';
import { EventTeam } from '../event-team.entity.js';
import type { RaceEnd, StintChange } from './telemetry-rules.js';

/** The latest live status of a team's car (one row per event team), plus which car the team's data is
 * about in the current race instance. */
@Entity('event_team_telemetry_state')
export class EventTeamTelemetryState {
  @PrimaryColumn({ name: 'event_team_id', type: 'uuid' })
  eventTeamId: string;

  @OneToOne(() => EventTeam, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'event_team_id' })
  eventTeam?: Relation<EventTeam>;

  /** The last accepted body without its laps (session, car, reporter, status). */
  @Column({ type: 'jsonb' })
  snapshot: Record<string, unknown>;

  @Column({ name: 'reporter_cust_id', type: 'int', nullable: true })
  reporterCustId: number | null;

  @Column({ name: 'reporter_driving', type: 'boolean', default: false })
  reporterDriving: boolean;

  @Column({ name: 'received_at', type: 'timestamptz', default: () => 'now()' })
  receivedAt: Date;

  /** The team's car in race instance `carSubsessionId` (see decideCar). */
  @Column({ name: 'car_subsession_id', type: 'bigint', nullable: true })
  carSubsessionId: string | null;

  @Column({ name: 'car_idx', type: 'int', nullable: true })
  carIdx: number | null;

  @Column({ name: 'car_set_by_driver', type: 'boolean', default: false })
  carSetByDriver: boolean;

  /** When the race clock ran out and whether the race is over (see raceEndStep); after the finish the team's
   * live data is ignored. */
  @Column({ name: 'race_end', type: 'jsonb', nullable: true })
  raceEnd: RaceEnd | null;

  /** The last driver change or refuelling stop, for the planner to ask about (see stintChangeStep). */
  @Column({ name: 'stint_change', type: 'jsonb', nullable: true })
  stintChange: StintChange | null;
}
