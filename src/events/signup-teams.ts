/** The ids of the teams a signup is placed on. Right after a placement is changed the new list is in
 * `teams`; a signup loaded from the database carries it in `eventTeamIds` (see EventSignup). */
export function teamIdsOf(signup: { teams?: { id: string }[]; eventTeamIds?: string[] }): string[] {
  return signup.teams?.map((team) => team.id) ?? signup.eventTeamIds ?? [];
}
