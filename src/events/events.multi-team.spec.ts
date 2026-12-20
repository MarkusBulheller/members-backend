import { describe, expect, it, vi } from 'vitest';
import { EventKind } from '../common/enums/event-kind.enum.js';
import { EventsService } from './events.service.js';

const EVENT = '11111111-1111-4111-8111-111111111111';
const CREW_A = '22222222-2222-4222-8222-222222222222';
const CREW_B = '33333333-3333-4333-8333-333333333333';
const SIGNUP = '44444444-4444-4444-8444-444444444444';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** An EventsService where only the event / signup / crew / lead repositories matter; the rest is inert. */
function makeService(kind: EventKind, placedOn: string[]) {
  const signup = { id: SIGNUP, eventId: EVENT, userId: USER, eventTeamIds: placedOn };
  const signupsRepository = {
    findOne: vi.fn().mockResolvedValue(signup),
    save: vi.fn(async (s: unknown) => s),
  };
  const eventsRepository = { findOne: vi.fn().mockResolvedValue({ id: EVENT, kind }) };
  const eventTeamsRepository = { findOne: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, eventId: EVENT })) };
  const leads = { delete: vi.fn().mockResolvedValue({ affected: 1 }) };
  const planEvents = { emit: vi.fn() };
  const stub = {} as never;
  const service = new EventsService(
    eventsRepository as never,
    signupsRepository as never,
    stub,
    eventTeamsRepository as never,
    stub,
    stub,
    stub,
    stub,
    planEvents as never,
    undefined,
    leads as never,
  );
  return { service, signupsRepository, leads, planEvents };
}

const savedTeamIds = (repo: { save: { mock: { calls: unknown[][] } } }) =>
  (repo.save.mock.calls[0][0] as { teams: { id: string }[] }).teams.map((t) => t.id);

describe('EventsService: a driver on several teams', () => {
  it('a weekly event keeps the first team when a second one is added', async () => {
    const { service, signupsRepository, leads, planEvents } = makeService(EventKind.WEEKLY, [CREW_A]);
    await service.placeSignupOnTeam(EVENT, SIGNUP, CREW_B, 'admin');
    expect(savedTeamIds(signupsRepository)).toEqual([CREW_A, CREW_B]);
    expect(leads.delete).not.toHaveBeenCalled();
    // Only the crew that gained the driver gets a plan update.
    expect(planEvents.emit).toHaveBeenCalledTimes(1);
    expect(planEvents.emit).toHaveBeenCalledWith(EVENT, CREW_B, 'drivers', 'admin');
  });

  it('adding a team the driver is already on changes nothing', async () => {
    const { service, signupsRepository, planEvents } = makeService(EventKind.WEEKLY, [CREW_A]);
    await service.placeSignupOnTeam(EVENT, SIGNUP, CREW_A);
    expect(savedTeamIds(signupsRepository)).toEqual([CREW_A]);
    expect(planEvents.emit).not.toHaveBeenCalled();
  });

  it('a special event keeps one team per driver: the new team replaces the old one', async () => {
    const { service, signupsRepository, leads } = makeService(EventKind.SPECIAL, [CREW_A]);
    await service.placeSignupOnTeam(EVENT, SIGNUP, CREW_B);
    expect(savedTeamIds(signupsRepository)).toEqual([CREW_B]);
    expect(leads.delete).toHaveBeenCalledWith({ eventTeamId: CREW_A, userId: USER });
  });

  it('removing one team keeps the other and drops only that crew\'s lead row', async () => {
    const { service, signupsRepository, leads, planEvents } = makeService(EventKind.WEEKLY, [CREW_A, CREW_B]);
    await service.removeSignupFromTeam(EVENT, SIGNUP, CREW_A, 'admin');
    expect(savedTeamIds(signupsRepository)).toEqual([CREW_B]);
    expect(leads.delete).toHaveBeenCalledTimes(1);
    expect(leads.delete).toHaveBeenCalledWith({ eventTeamId: CREW_A, userId: USER });
    expect(planEvents.emit).toHaveBeenCalledWith(EVENT, CREW_A, 'drivers', 'admin');
  });

  it('"not on any team" clears every placement and every lead row', async () => {
    const { service, signupsRepository, leads } = makeService(EventKind.WEEKLY, [CREW_A, CREW_B]);
    await service.assignSignupTeam(EVENT, SIGNUP, null);
    expect(savedTeamIds(signupsRepository)).toEqual([]);
    expect(leads.delete).toHaveBeenCalledTimes(2);
  });

  it('cancelling a signup drops the lead rows of every team it was on', async () => {
    const { service, leads } = makeService(EventKind.WEEKLY, [CREW_A, CREW_B]);
    await service.cancelSignup(EVENT, USER);
    expect(leads.delete).toHaveBeenCalledWith({ eventTeamId: CREW_A, userId: USER });
    expect(leads.delete).toHaveBeenCalledWith({ eventTeamId: CREW_B, userId: USER });
  });
});
