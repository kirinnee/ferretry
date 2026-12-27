import type { CompactionExtras, LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';

/** The pane's agenda variable (read by `instructions` and the agenda prompt section): `1` told, `0` not told. */
const AGENDA_ENV = 'FY_AGENDA';

/**
 * `launch.parts`: what a launch says about agenda mode. `FY_AGENDA` follows the switch recorded for the ferret (or the
 * machine default when none was), so the pane is told what every surface shows and Ferrets records it for `instructions`. A lead that starts with
 * it off reads that at the end of its instructions: the agenda's own text is chosen for the whole machine and still stands above.
 */
export const agendaLaunchPart = (
  enabled: (ferret: string) => Promise<boolean>,
  adopt?: (ferret: string, on: boolean) => Promise<void>,
): LaunchPartSource => ({
  parts: async ({ ferret }): Promise<readonly LaunchPart[]> => [
    { kind: 'env', env: { [AGENDA_ENV]: (await enabled(ferret)) ? '1' : '0' } },
  ],
  // A lead started with the agenda off is not given the agenda's texts at all: it gets the ones a computer without the agenda has.
  without: async ({ ferret, role }) => (role === 'lead' && !(await enabled(ferret)) ? ['agenda'] : []),
  ...(adopt === undefined
    ? {}
    : {
        adopt: async (ferret: string, modes: Readonly<Record<string, boolean>>) => {
          if (modes.agenda !== undefined) await adopt(ferret, modes.agenda);
        },
      }),
});

/** The owner's rules, which a helper writes down too. Where `fy agenda all` can be printed, the page stands below the list instead. */
export const RULES_COMPACTION: CompactionExtras = {
  order: 50,
  reabsorb: 'Your rules, if you have any: `fy agenda rules` prints the ones in force.',
  page: 'Your rules in force are printed below, as of now; `fy agenda rules` prints them again.',
  keep: 'the rules in force from the owner (their ids and words)',
  reread: 'the rules',
  says: 'rules',
};

/** What a lead reads again after a compaction besides its rules: its items. The page of `fy agenda all` holds them. Its topics are the Topics plugin's line. */
export const HELD_COMPACTION: CompactionExtras = {
  order: 52,
  reabsorb:
    'Your other open agenda items: `fy agenda all` prints everything you hold open on one page, then `fy agenda show <id>` for each.',
  page: 'Everything you hold open for the owner is printed there too; `fy agenda all` prints the page again.',
  keep: 'your open agenda item ids',
  reread: 'the agenda',
};

/** A helper raises nothing for the owner, and a ferret whose agenda mode is off is told nothing of the agenda: both read their rules alone. */
export const agendaCompactionParts = (enabled: (ferret: string) => Promise<boolean>): LaunchPartSource => ({
  parts: async ({ ferret, role }): Promise<readonly LaunchPart[]> =>
    [RULES_COMPACTION, ...(role === 'lead' && (await enabled(ferret)) ? [HELD_COMPACTION] : [])].map(extra => ({
      kind: 'compaction',
      ...extra,
    })),
});
