import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { RaffleCycle } from './raffle-cycle.entity.js';
import { RaffleWinner } from './raffle-winner.entity.js';

export type RaffleDrawKind = 'QUARTERLY' | 'YEARLY';
export type RaffleDrawStatus = 'PENDING' | 'DRAWN';

/** One draw of a cycle (a season's quarterly draw, or the yearly one). It uses every entry earned
 * before `cutoffAt`; the winners of 1st, 2nd, ... are picked at random in proportion to entries. */
@Entity('raffle_draws')
export class RaffleDraw {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => RaffleCycle, (cycle) => cycle.draws, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'cycle_id' })
  cycle: Relation<RaffleCycle>;

  @Index('idx_raffle_draws_cycle_id')
  @Column({ name: 'cycle_id' })
  cycleId: string;

  /** "S1", "S2", ... */
  @Column()
  name: string;

  @Column({ type: 'varchar', length: 10 })
  kind: RaffleDrawKind;

  @Column({ name: 'cutoff_at', type: 'timestamptz' })
  cutoffAt: Date;

  /** What each place wins, 1st first. The number of entries is the number of places drawn. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  prizes: string[];

  @Column({ type: 'varchar', length: 10, default: 'PENDING' })
  status: RaffleDrawStatus;

  @Column({ name: 'drawn_at', type: 'timestamptz', nullable: true })
  drawnAt: Date | null;

  @Column({ name: 'drawn_by_user_id', type: 'varchar', nullable: true })
  drawnByUserId: string | null;

  /** Everyone's entries at the moment of the draw, kept so a result can be checked afterwards. */
  @Column({ name: 'pool_snapshot', type: 'jsonb', nullable: true })
  poolSnapshot: { driverProfileId: string; displayName: string; entries: number }[] | null;

  @OneToMany(() => RaffleWinner, (winner) => winner.draw)
  winners: Relation<RaffleWinner>[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
