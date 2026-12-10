import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { Car } from '../cars/car.entity.js';
import { Role } from '../common/enums/role.enum.js';
import { SignupStatus } from '../common/enums/signup-status.enum.js';
import { Sim } from '../common/enums/sim.enum.js';
import { UserStatus } from '../common/enums/user-status.enum.js';
import { DriverProfile } from '../drivers/driver-profile.entity.js';
import { EventSignup } from '../events/event-signup.entity.js';
import { EventTeamLead } from '../events/event-team-lead.entity.js';
import { EventTeam } from '../events/event-team.entity.js';
import { Event } from '../events/event.entity.js';
import { IracingCar } from '../iracing/iracing-car.entity.js';
import { IracingTrack } from '../iracing/iracing-track.entity.js';
import { Track } from '../tracks/track.entity.js';
import { User } from '../users/user.entity.js';
import {
  type CatalogEntry,
  catalogMatches,
  catalogTrackName,
  type ManualOwnedContent,
  type OwnStatus,
  ownership,
  type Ownership,
} from './owned-content.rules.js';

/** One iRacing car, as shown in a member's own list. */
export interface OwnedCar extends Ownership {
  iracingId: number;
  name: string;
  /** iRacing's category: sports_car, formula_car, oval, dirt_oval, dirt_road. */
  category: string;
  /** One of the cars the team has set up. */
  usedByTeam: boolean;
}

/** One whole iRacing track (all its layouts), as shown in a member's own list. */
export interface OwnedTrack extends Ownership {
  /** Stable key for the whole track: its package, or its name before the catalog knows packages. */
  key: string;
  name: string;
  /** iRacing's category: road, oval, dirt_road, dirt_oval. */
  category: string;
  /** Every layout's track id (ticking the track ticks all of them). */
  iracingIds: number[];
  /** One of its layouts is a track the team has set up. */
  usedByTeam: boolean;
}

export interface MyOwnedContent {
  /** iRacing account linked and its owned content read at least once. */
  fromIracing: boolean;
  iracingSyncedAt: string | null;
  /** All current iRacing content, not only what the team has set up. */
  cars: OwnedCar[];
  tracks: OwnedTrack[];
}

export interface EventOwnership {
  /** False for events that are not iRacing events: nothing to show. */
  applies: boolean;
  /** The viewer sees every member of the event (admin or lead of one of its teams), or only themselves. */
  everyone: boolean;
  track: { id: string; name: string } | null;
  /** The cars of the event's classes and the teams' cars. */
  cars: { id: string; name: string; carClass: string }[];
  members: { userId: string; name: string; track: OwnStatus | null; cars: Record<string, OwnStatus> }[];
}

export type OwnCounts = Record<string, { owned: number; notOwned: number; unknown: number }>;

type Item = { kind: 'car' | 'track'; id: string; name: string };
type ProfileContent = Pick<DriverProfile, 'id' | 'userId' | 'displayName' | 'iracingOwnedContent' | 'manualOwnedContent'>;

/** Which of our iRacing cars and tracks members own. Only admins and team leads see other members'; each
 * member sees their own. Never blocks anything: it feeds warnings and counts. */
@Injectable()
export class OwnedContentService {
  constructor(
    @InjectRepository(DriverProfile) private readonly profiles: Repository<DriverProfile>,
    @InjectRepository(Car) private readonly cars: Repository<Car>,
    @InjectRepository(Track) private readonly tracks: Repository<Track>,
    @InjectRepository(IracingCar) private readonly iracingCars: Repository<IracingCar>,
    @InjectRepository(IracingTrack) private readonly iracingTracks: Repository<IracingTrack>,
    @InjectRepository(Event) private readonly events: Repository<Event>,
    @InjectRepository(EventTeam) private readonly teams: Repository<EventTeam>,
    @InjectRepository(EventSignup) private readonly signups: Repository<EventSignup>,
    @InjectRepository(EventTeamLead) private readonly leads: Repository<EventTeamLead>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  // --- the viewer's own -----------------------------------------------------------------------------------

  async mine(userId: string): Promise<MyOwnedContent> {
    const [profile, catalogCars, catalogTracks, rosterCars, rosterTracks] = await Promise.all([
      this.profileOf(userId),
      this.iracingCars.find({ where: { retired: false }, order: { carName: 'ASC' } }),
      this.iracingTracks.find({ where: { retired: false }, order: { trackName: 'ASC', configName: 'ASC' } }),
      this.cars.find({ where: { active: true }, select: { id: true, name: true } }),
      this.tracks.find({ where: { active: true }, select: { id: true, name: true } }),
    ]);
    const iracing = profile?.iracingOwnedContent ?? null;
    const manual = profile?.manualOwnedContent ?? null;
    const rosterCarNames = new Set(rosterCars.map((c) => c.name.trim().toLowerCase()));
    const rosterTrackNames = new Set(rosterTracks.map((t) => t.name.trim().toLowerCase()));

    const cars: OwnedCar[] = catalogCars.map((c) => {
      const entry: CatalogEntry = { id: c.carId, name: c.carName, packageId: c.packageId, free: c.freeWithSubscription };
      return {
        iracingId: c.carId,
        name: c.carName,
        category: (c.categories ?? '').split(',')[0]?.trim() || 'other',
        usedByTeam: rosterCarNames.has(c.carName.trim().toLowerCase()),
        ...ownership({ kind: 'car', matches: [entry], iracing, manual }),
      };
    });

    // A whole track: every layout in the same package (or of the same name until the catalog knows packages).
    const groups = new Map<string, IracingTrack[]>();
    for (const t of catalogTracks) {
      const key = t.packageId !== null ? `p${t.packageId}` : `n${t.trackName.trim().toLowerCase()}`;
      groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    const tracks: OwnedTrack[] = [...groups.entries()].map(([key, layouts]) => {
      const matches = layouts.map((t) => ({ id: t.trackId, name: t.trackName, packageId: t.packageId, free: t.freeWithSubscription }));
      return {
        key,
        name: layouts[0].trackName,
        category: layouts[0].category ?? 'other',
        iracingIds: layouts.map((t) => t.trackId),
        usedByTeam: layouts.some((t) => rosterTrackNames.has(catalogTrackName(t.trackName, t.configName).trim().toLowerCase())),
        ...ownership({ kind: 'track', matches, iracing, manual }),
      };
    });
    // Two packages under the same name (an old version of a track): tell them apart by a layout.
    const nameCount = new Map<string, number>();
    for (const t of tracks) nameCount.set(t.name, (nameCount.get(t.name) ?? 0) + 1);
    for (const t of tracks) {
      if ((nameCount.get(t.name) ?? 0) > 1) {
        const layout = groups.get(t.key)?.[0]?.configName;
        if (layout) t.name = `${t.name} (${layout})`;
      }
    }
    // Current content first, "[Legacy]" / "[Retired]" versions after it.
    const old = (name: string) => (name.startsWith('[') ? 1 : 0);
    const byName = (a: { name: string }, b: { name: string }) => old(a.name) - old(b.name) || a.name.localeCompare(b.name);
    cars.sort(byName);
    tracks.sort(byName);

    return { fromIracing: Boolean(iracing), iracingSyncedAt: iracing?.syncedAt ?? null, cars, tracks };
  }

  /** Replaces what the member ticked by hand (iRacing car ids and track ids). Ids not in the catalog are refused. */
  async setMine(userId: string, manual: ManualOwnedContent): Promise<MyOwnedContent> {
    const profile = await this.profiles.findOne({ where: { userId }, select: { id: true } });
    if (!profile) throw new NotFoundException('Create your driver profile first');
    const iracingCarIds = [...new Set(manual.iracingCarIds)].sort((a, b) => a - b);
    const iracingTrackIds = [...new Set(manual.iracingTrackIds)].sort((a, b) => a - b);
    const [carCount, trackCount] = await Promise.all([
      iracingCarIds.length ? this.iracingCars.count({ where: { carId: In(iracingCarIds) } }) : 0,
      iracingTrackIds.length ? this.iracingTracks.count({ where: { trackId: In(iracingTrackIds) } }) : 0,
    ]);
    if (carCount !== iracingCarIds.length || trackCount !== iracingTrackIds.length) throw new BadRequestException('Unknown car or track');
    await this.profiles.update(profile.id, { manualOwnedContent: { iracingCarIds, iracingTrackIds } });
    return this.mine(userId);
  }

  // --- for one event ----------------------------------------------------------------------------------------

  async forEvent(eventId: string, viewer: Pick<User, 'id' | 'role'>): Promise<EventOwnership> {
    const event = await this.events.findOne({ where: { id: eventId }, relations: { track: true } });
    if (!event) throw new NotFoundException('Event not found');
    const everyone = viewer.role === Role.ADMIN || (await this.leadsInEvent(eventId, viewer.id));
    if (event.sim !== Sim.IRACING) return { applies: false, everyone, track: null, cars: [], members: [] };

    const teams = await this.teams.find({ where: { eventId }, select: { id: true, carId: true } });
    const teamCarIds = teams.flatMap((t) => (t.carId ? [t.carId] : []));
    const classes = event.carClasses ?? [];
    const cars = await this.cars.find({
      where: [
        ...(classes.length ? [{ carClass: In(classes), active: true }] : []),
        ...(teamCarIds.length ? [{ id: In(teamCarIds) }] : []),
      ],
      order: { carClass: 'ASC', name: 'ASC' },
    });
    const track = event.track ? { id: event.track.id, name: event.track.name } : null;

    // Admins and leads get everyone signed up, and always themselves too (for their own sign-up note,
    // before they have signed up).
    const userIds = everyone
      ? [
          ...new Set([
            ...(await this.signups.find({ where: { eventId, status: Not(SignupStatus.CANCELLED) }, select: { userId: true } })).map((s) => s.userId),
            viewer.id,
          ]),
        ]
      : [viewer.id];
    const profiles = await this.profilesOf(userIds);
    const byUser = new Map(profiles.map((p) => [p.userId as string, p]));
    const names = await this.namesOf(userIds, byUser);
    const catalogs = await this.catalogs();
    const items: Item[] = [...(track ? [{ kind: 'track' as const, ...track }] : []), ...cars.map((c) => ({ kind: 'car' as const, id: c.id, name: c.name }))];

    const members = userIds.map((userId) => {
      const statuses = this.statuses(byUser.get(userId) ?? null, items, catalogs);
      return {
        userId,
        name: names.get(userId) ?? 'Unknown driver',
        track: track ? (statuses.get(track.id)?.status ?? 'UNKNOWN') : null,
        cars: Object.fromEntries(cars.map((c) => [c.id, statuses.get(c.id)?.status ?? 'UNKNOWN'])),
      };
    });
    return { applies: true, everyone, track, cars: cars.map((c) => ({ id: c.id, name: c.name, carClass: c.carClass })), members };
  }

  /** For the readiness check: each user's ownership of the event's track and of one car. */
  async statusesForUsers(userIds: string[], trackId: string | null, carIds: string[]): Promise<Map<string, Map<string, OwnStatus>>> {
    const result = new Map<string, Map<string, OwnStatus>>();
    if (userIds.length === 0) return result;
    const [track, cars, profiles, catalogs] = await Promise.all([
      trackId ? this.tracks.findOne({ where: { id: trackId }, select: { id: true, name: true } }) : null,
      carIds.length ? this.cars.find({ where: { id: In(carIds) }, select: { id: true, name: true } }) : [],
      this.profilesOf(userIds),
      this.catalogs(),
    ]);
    const items: Item[] = [...(track ? [{ kind: 'track' as const, id: track.id, name: track.name }] : []), ...cars.map((c) => ({ kind: 'car' as const, id: c.id, name: c.name }))];
    const byUser = new Map(profiles.map((p) => [p.userId as string, p]));
    for (const userId of userIds) {
      const statuses = this.statuses(byUser.get(userId) ?? null, items, catalogs);
      result.set(userId, new Map([...statuses].map(([id, own]) => [id, own.status])));
    }
    return result;
  }

  // --- across all members -----------------------------------------------------------------------------------

  /** How many approved members own each of our cars and tracks. Admins and team leads. */
  async counts(viewer: Pick<User, 'id' | 'role'>): Promise<{ members: number; cars: OwnCounts; tracks: OwnCounts }> {
    await this.assertAdminOrLead(viewer);
    const [cars, tracks, profiles, catalogs] = await Promise.all([
      this.cars.find({ where: { active: true }, select: { id: true, name: true } }),
      this.tracks.find({ where: { active: true }, select: { id: true, name: true } }),
      this.approvedMemberProfiles(),
      this.catalogs(),
    ]);
    const tally = (kind: 'car' | 'track', list: { id: string; name: string }[]): OwnCounts => {
      const out: OwnCounts = {};
      for (const entry of list) {
        const matches = catalogMatches(entry.name, kind === 'car' ? catalogs.cars : catalogs.tracks);
        const count = { owned: 0, notOwned: 0, unknown: 0 };
        for (const p of profiles) {
          const { status } = ownership({ kind, matches, iracing: p.iracingOwnedContent, manual: p.manualOwnedContent });
          if (status === 'OWNED') count.owned += 1;
          else if (status === 'NOT_OWNED') count.notOwned += 1;
          else count.unknown += 1;
        }
        out[entry.id] = count;
      }
      return out;
    };
    return { members: profiles.length, cars: tally('car', cars), tracks: tally('track', tracks) };
  }

  /** Every approved member's ownership of one of our cars or tracks. Admins and team leads. */
  async owners(
    kind: 'car' | 'track',
    id: string,
    viewer: Pick<User, 'id' | 'role'>,
  ): Promise<{ iracing: boolean; owners: { driverProfileId: string; name: string; status: OwnStatus }[] }> {
    await this.assertAdminOrLead(viewer);
    const entry = kind === 'car' ? await this.cars.findOne({ where: { id }, select: { id: true, name: true } }) : await this.tracks.findOne({ where: { id }, select: { id: true, name: true } });
    if (!entry) throw new NotFoundException(kind === 'car' ? 'Car not found' : 'Track not found');
    const [profiles, catalogs] = await Promise.all([this.approvedMemberProfiles(), this.catalogs()]);
    const matches = catalogMatches(entry.name, kind === 'car' ? catalogs.cars : catalogs.tracks);
    if (matches.length === 0) return { iracing: false, owners: [] };
    const owners = profiles
      .map((p) => ({
        driverProfileId: p.id,
        name: p.displayName,
        status: ownership({ kind, matches, iracing: p.iracingOwnedContent, manual: p.manualOwnedContent }).status,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { iracing: true, owners };
  }

  // --- helpers ----------------------------------------------------------------------------------------------

  private statuses(profile: ProfileContent | null, items: Item[], catalogs: { cars: CatalogEntry[]; tracks: CatalogEntry[] }): Map<string, Ownership> {
    return new Map(
      items.map((item) => [
        item.id,
        ownership({
          kind: item.kind,
         
          matches: catalogMatches(item.name, item.kind === 'car' ? catalogs.cars : catalogs.tracks),
          iracing: profile?.iracingOwnedContent ?? null,
          manual: profile?.manualOwnedContent ?? null,
        }),
      ]),
    );
  }

  private async catalogs(): Promise<{ cars: CatalogEntry[]; tracks: CatalogEntry[] }> {
    const [cars, tracks] = await Promise.all([
      this.iracingCars.find({ select: { carId: true, carName: true, packageId: true, freeWithSubscription: true } }),
      this.iracingTracks.find({ select: { trackId: true, trackName: true, configName: true, packageId: true, freeWithSubscription: true } }),
    ]);
    return {
      cars: cars.map((c) => ({ id: c.carId, name: c.carName, packageId: c.packageId, free: c.freeWithSubscription })),
      tracks: tracks.map((t) => ({ id: t.trackId, name: catalogTrackName(t.trackName, t.configName), packageId: t.packageId, free: t.freeWithSubscription })),
    };
  }

  private profileOf(userId: string): Promise<ProfileContent | null> {
    return this.profiles.findOne({ where: { userId }, select: { id: true, userId: true, displayName: true, iracingOwnedContent: true, manualOwnedContent: true } });
  }

  private profilesOf(userIds: string[]): Promise<ProfileContent[]> {
    if (userIds.length === 0) return Promise.resolve([]);
    return this.profiles.find({
      where: { userId: In(userIds) },
      select: { id: true, userId: true, displayName: true, iracingOwnedContent: true, manualOwnedContent: true },
    });
  }

  private async approvedMemberProfiles(): Promise<ProfileContent[]> {
    const approved = await this.users.find({ where: { status: UserStatus.APPROVED }, select: { id: true } });
    return this.profilesOf(approved.map((u) => u.id));
  }

  private async namesOf(userIds: string[], byUser: Map<string, ProfileContent>): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const [userId, p] of byUser) names.set(userId, p.displayName);
    const missing = userIds.filter((id) => !names.has(id));
    if (missing.length) {
      const users = await this.users.find({ where: { id: In(missing) }, select: { id: true, discordGlobalName: true, discordUsername: true } });
      for (const u of users) names.set(u.id, u.discordGlobalName ?? u.discordUsername);
    }
    return names;
  }

  private async leadsInEvent(eventId: string, userId: string): Promise<boolean> {
    return this.leads.exists({ where: { userId, eventTeam: { eventId } } });
  }

  private async assertAdminOrLead(viewer: Pick<User, 'id' | 'role'>): Promise<void> {
    if (viewer.role === Role.ADMIN) return;
    if (await this.leads.exists({ where: { userId: viewer.id } })) return;
    throw new ForbiddenException('Only admins and team leads can see what members own');
  }
}
