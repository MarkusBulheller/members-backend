import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** A race whose pace figures are already stored (separate from the car-usage list: that one was filled before
 * pace existed). */
@Entity('iracing_pace_scanned_subsessions')
export class IracingPaceScannedSubsession {
  @PrimaryColumn({ name: 'subsession_id', type: 'int' })
  subsessionId: number;

  @Column({ name: 'season_id', type: 'int' })
  seasonId: number;

  @CreateDateColumn({ name: 'scanned_at', type: 'timestamptz' })
  scannedAt: Date;
}
