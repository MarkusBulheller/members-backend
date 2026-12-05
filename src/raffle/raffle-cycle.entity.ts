import { Column, CreateDateColumn, Entity, OneToMany, PrimaryGeneratedColumn, type Relation } from 'typeorm';
import { RaffleDraw } from './raffle-draw.entity.js';

/** One raffle year: entries earned inside [startsAt, endsAt) stack up over its draws and start from
 * zero in the next cycle. */
@Entity('raffle_cycles')
export class RaffleCycle {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt: Date;

  @OneToMany(() => RaffleDraw, (draw) => draw.cycle)
  draws: Relation<RaffleDraw>[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
