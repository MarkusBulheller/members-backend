/** Which iRacing cars and tracks a member owns: read from their own iRacing account when they link it (and on
 * the weekly refresh), or ticked by hand. Pure: no database. */

/** OWNED / NOT_OWNED, or UNKNOWN when nothing is known about this member (not linked and nothing ticked). */
export type OwnStatus = 'OWNED' | 'NOT_OWNED' | 'UNKNOWN';

/** What iRacing's /member/info says the member owns. Packages hold content: a car package one or more cars,
 * a track package every layout of a track. */
export interface IracingOwnedContent {
  carPackageIds: number[];
  carIds: number[];
  trackPackageIds: number[];
  trackIds: number[];
  /** When it was read (ISO). */
  syncedAt: string;
}

/** What the member ticked by hand, as iRacing ids (cars by car id, tracks by every layout's track id), so it
 * covers all iRacing content, not only the cars and tracks the team has set up. */
export interface ManualOwnedContent {
  iracingCarIds: number[];
  iracingTrackIds: number[];
}

/** One entry of our copy of iRacing's car or track catalog. */
export interface CatalogEntry {
  id: number;
  /** Cars: the car name. Tracks: "Track name" or "Track name - Layout", like our own track names. */
  name: string;
  packageId: number | null;
  free: boolean;
}

/** The owned content in a /member/info answer, or null when the answer has none of it (then nothing is
 * known and the stored data is left alone). Each package is `{ package_id, content_ids: number[] }`. */
export function extractOwnedContent(memberInfo: Record<string, unknown> | null, now: Date): IracingOwnedContent | null {
  if (!memberInfo) return null;
  const cars = memberInfo.car_packages;
  const tracks = memberInfo.track_packages;
  if (!Array.isArray(cars) && !Array.isArray(tracks)) return null;
  const read = (list: unknown): { packageIds: number[]; contentIds: number[] } => {
    const packageIds = new Set<number>();
    const contentIds = new Set<number>();
    for (const entry of Array.isArray(list) ? list : []) {
      if (!entry || typeof entry !== 'object') continue;
      const { package_id: packageId, content_ids: content } = entry as { package_id?: unknown; content_ids?: unknown };
      if (typeof packageId === 'number' && Number.isFinite(packageId)) packageIds.add(packageId);
      if (Array.isArray(content)) for (const id of content) if (typeof id === 'number' && Number.isFinite(id)) contentIds.add(id);
    }
    return { packageIds: [...packageIds].sort((a, b) => a - b), contentIds: [...contentIds].sort((a, b) => a - b) };
  };
  const car = read(cars);
  const track = read(tracks);
  return { carPackageIds: car.packageIds, carIds: car.contentIds, trackPackageIds: track.packageIds, trackIds: track.contentIds, syncedAt: now.toISOString() };
}

const norm = (s: string) => s.trim().toLowerCase();

/** The catalog entries one of our cars or tracks stands for, matched by name (our cars and tracks are picked
 * from the catalog and named after it). */
export function catalogMatches(name: string, catalog: readonly CatalogEntry[]): CatalogEntry[] {
  const target = norm(name);
  return catalog.filter((entry) => norm(entry.name) === target);
}

/** A catalog track's name the way our own tracks are named: "Track" or "Track - Layout". All layouts of a
 * track are in the same package, so matching the layout still means the whole track. */
export function catalogTrackName(trackName: string, configName: string | null): string {
  return configName ? `${trackName} - ${configName}` : trackName;
}

export interface OwnershipInput {
  kind: 'car' | 'track';
  /** The catalog entries it stands for (empty: not an iRacing item we can match). */
  matches: readonly CatalogEntry[];
  iracing: IracingOwnedContent | null;
  manual: ManualOwnedContent | null;
}

export interface Ownership {
  status: OwnStatus;
  /** Where OWNED comes from. */
  fromIracing: boolean;
  ticked: boolean;
  free: boolean;
}

/** Whether a member owns one of our iRacing cars or tracks. Free content is owned by everyone. Otherwise owned when
 * iRacing says so or the member ticked it; not owned when there is iRacing data or a ticked list and neither
 * says so; unknown when there is neither. */
export function ownership(input: OwnershipInput): Ownership {
  // Not in iRacing's catalog (an LMU car, or the catalog isn't synced): nothing to own.
  if (input.matches.length === 0) return { status: 'UNKNOWN', fromIracing: false, ticked: false, free: false };
  const free = input.matches.some((m) => m.free);
  const tickedIds = new Set((input.kind === 'car' ? input.manual?.iracingCarIds : input.manual?.iracingTrackIds) ?? []);
  const ticked = input.matches.some((m) => tickedIds.has(m.id));
  let fromIracing = false;
  if (input.iracing) {
    const ids = new Set(input.kind === 'car' ? input.iracing.carIds : input.iracing.trackIds);
    const packages = new Set(input.kind === 'car' ? input.iracing.carPackageIds : input.iracing.trackPackageIds);
    fromIracing = input.matches.some((m) => ids.has(m.id) || (m.packageId !== null && packages.has(m.packageId)));
  }
  if (free || fromIracing || ticked) return { status: 'OWNED', fromIracing, ticked, free };
  const known = input.iracing !== null || input.manual !== null;
  return { status: known ? 'NOT_OWNED' : 'UNKNOWN', fromIracing, ticked, free };
}
