import { describe, expect, it } from 'vitest';
import { type CatalogEntry, catalogMatches, catalogTrackName, extractOwnedContent, type IracingOwnedContent, ownership } from './owned-content.rules.js';

const NOW = new Date('2026-12-10T12:00:00Z');

describe('extractOwnedContent', () => {
  it('reads the car and track packages of /member/info', () => {
    const info = {
      cust_id: 1,
      car_packages: [
        { package_id: 20, content_ids: [11, 12] },
        { package_id: 21, content_ids: [13] },
      ],
      track_packages: [{ package_id: 90, content_ids: [301, 302, 303] }],
    };
    expect(extractOwnedContent(info, NOW)).toEqual({
      carPackageIds: [20, 21],
      carIds: [11, 12, 13],
      trackPackageIds: [90],
      trackIds: [301, 302, 303],
      syncedAt: NOW.toISOString(),
    });
  });

  it('gives null when the answer has no packages at all (nothing known, keep what is stored)', () => {
    expect(extractOwnedContent({ cust_id: 1 }, NOW)).toBeNull();
    expect(extractOwnedContent(null, NOW)).toBeNull();
  });

  it('skips odd entries and keeps an empty list as "owns nothing of that kind"', () => {
    const result = extractOwnedContent({ car_packages: [null, { package_id: 'x' }, { package_id: 5, content_ids: [7, 'y'] }], track_packages: [] }, NOW);
    expect(result).toMatchObject({ carPackageIds: [5], carIds: [7], trackPackageIds: [], trackIds: [] });
  });
});

describe('catalogMatches', () => {
  const tracks: CatalogEntry[] = [
    { id: 301, name: catalogTrackName('Circuit de Spa-Francorchamps', 'Endurance'), packageId: 90, free: false },
    { id: 302, name: catalogTrackName('Circuit de Spa-Francorchamps', 'Grand Prix Pits'), packageId: 90, free: false },
    { id: 400, name: catalogTrackName('Lime Rock Park', null), packageId: 91, free: true },
  ];

  it('matches our track names ("Track - Layout") and is not fooled by case or spaces', () => {
    expect(catalogMatches(' circuit de spa-francorchamps - endurance', tracks).map((m) => m.id)).toEqual([301]);
    expect(catalogMatches('Lime Rock Park', tracks).map((m) => m.id)).toEqual([400]);
    expect(catalogMatches('Nürburgring', tracks)).toEqual([]);
  });
});

describe('ownership', () => {
  const spa: CatalogEntry[] = [{ id: 302, name: 'Spa - Grand Prix Pits', packageId: 90, free: false }];
  const free: CatalogEntry[] = [{ id: 400, name: 'Lime Rock Park', packageId: 91, free: true }];
  const bmw: CatalogEntry[] = [{ id: 11, name: 'BMW M4 GT3', packageId: 20, free: false }];
  const iracing = (extra: Partial<IracingOwnedContent> = {}): IracingOwnedContent => ({
    carPackageIds: [],
    carIds: [],
    trackPackageIds: [],
    trackIds: [],
    syncedAt: NOW.toISOString(),
    ...extra,
  });

  it('owned when iRacing lists the layout, or the package of the track', () => {
    expect(ownership({ kind: 'track', matches: spa, iracing: iracing({ trackIds: [302] }), manual: null })).toMatchObject({ status: 'OWNED', fromIracing: true });
    expect(ownership({ kind: 'track', matches: spa, iracing: iracing({ trackPackageIds: [90] }), manual: null }).status).toBe('OWNED');
  });

  it('not owned when iRacing data exists and does not list it', () => {
    expect(ownership({ kind: 'track', matches: spa, iracing: iracing({ trackIds: [999] }), manual: null }).status).toBe('NOT_OWNED');
  });

  it('free content is owned by everyone, even without any data', () => {
    expect(ownership({ kind: 'track', matches: free, iracing: null, manual: null })).toMatchObject({ status: 'OWNED', free: true });
  });

  it('ticked by hand counts, also on top of the iRacing data', () => {
    expect(ownership({ kind: 'car', matches: bmw, iracing: null, manual: { iracingCarIds: [11], iracingTrackIds: [] } })).toMatchObject({ status: 'OWNED', ticked: true });
    expect(ownership({ kind: 'track', matches: spa, iracing: iracing(), manual: { iracingCarIds: [], iracingTrackIds: [302] } }).status).toBe('OWNED');
  });

  it('a ticked list means the rest is not owned; no data at all means unknown', () => {
    expect(ownership({ kind: 'car', matches: bmw, iracing: null, manual: { iracingCarIds: [99], iracingTrackIds: [] } }).status).toBe('NOT_OWNED');
    expect(ownership({ kind: 'track', matches: spa, iracing: null, manual: null }).status).toBe('UNKNOWN');
  });

  it('an item that is not in the iRacing catalog (an LMU car) is never owned or missing', () => {
    expect(ownership({ kind: 'car', matches: [], iracing: iracing({ carIds: [1] }), manual: null }).status).toBe('UNKNOWN');
    expect(ownership({ kind: 'car', matches: [], iracing: null, manual: { iracingCarIds: [1], iracingTrackIds: [] } }).status).toBe('UNKNOWN');
  });
});
