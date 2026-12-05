import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { RaffleCycle } from './raffle-cycle.entity.js';

/** A manual correction by an admin (e.g. credit for spotting a whole race, or a fix): entries added or
 * removed for one driver, with the reason. It counts for draws whose cutoff is after `effectiveAt`. */
@Entity('raffle_adjustments')
export class RaffleAdjustment {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => RaffleCycle, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'cycle_id' })
  cycle: Relation<RaffleCycle>;

  @Index('idx_raffle_adjustments_cycle_id')
  @Column({ name: 'cycle_id' })
  cycleId: string;

  @Column({ name: 'driver_profile_id', type: 'uuid' })
  driverProfileId: string;

  @Column({ type: 'int' })
  delta: number;

  @Column({ type: 'text' })
  reason: string;

  @Column({ name: 'effective_at', type: 'timestamptz' })
  effectiveAt: Date;

  @Column({ name: 'created_by_user_id', type: 'varchar', nullable: true })
  createdByUserId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
