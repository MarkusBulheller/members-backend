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
import { RaffleDraw } from './raffle-draw.entity.js';

export type RaffleWinnerStatus = 'UNCLAIMED' | 'CLAIMED' | 'FORFEITED';

/** One place of a draw. A winner who does not claim in time is FORFEITED and a new row is drawn for the
 * same place, so the history stays visible. */
@Entity('raffle_winners')
export class RaffleWinner {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => RaffleDraw, (draw) => draw.winners, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'draw_id' })
  draw: Relation<RaffleDraw>;

  @Index('idx_raffle_winners_draw_id')
  @Column({ name: 'draw_id' })
  drawId: string;

  /** 1 = first place. */
  @Column({ type: 'int' })
  place: number;

  /** Plain column: the driver may be deleted later, the result must stay readable. */
  @Column({ name: 'driver_profile_id', type: 'uuid' })
  driverProfileId: string;

  @Column({ name: 'display_name' })
  displayName: string;

  @Column()
  prize: string;

  @Column({ type: 'varchar', length: 10, default: 'UNCLAIMED' })
  status: RaffleWinnerStatus;

  @Column({ name: 'claim_deadline', type: 'timestamptz' })
  claimDeadline: Date;

  @Column({ name: 'claimed_at', type: 'timestamptz', nullable: true })
  claimedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
