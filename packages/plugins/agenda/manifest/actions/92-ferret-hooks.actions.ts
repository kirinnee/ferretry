/** The hooks other plugins offer that Agenda takes: the composer's `^` and `#` menus, the session archive's keep rule, the launch parts and Logins' reminder slot. */
import { manifestFragment } from '@ferretry/kernel/manifest';
import { AgendaModes, ASK_REFERENCE_SIGIL, TOPIC_REFERENCE_SIGIL } from '@ferretry/core-asks/contract/v2';
import { ArchiveKeeps, LaunchParts } from '@ferretry/core-ferrets/contract';
import { ReferenceCatalog } from '@ferretry/plugin-conversation/contract';
import { LoginsRequestReminders } from '@ferretry/plugin-logins/contract';

export default manifestFragment({
  hooks: {
    takes: [
      // The composer's `!` menu is this plugin's: the ferret's open asks (reference.catalog).
      { hook: ReferenceCatalog, key: ASK_REFERENCE_SIGIL },
      // The composer's `#` menu is this plugin's too: the machine's topics (reference.catalog).
      { hook: ReferenceCatalog, key: TOPIC_REFERENCE_SIGIL },
      // The session archive's keep rule (Ferrets' `session.archive-keeps`): a ferret whose board holds an open item stays live.
      { hook: ArchiveKeeps },
      { hook: LaunchParts },
      // Asks asks at each raise of a ferret whether its agenda is on.
      { hook: AgendaModes, key: 'agenda' },
      // Logins' asking ahead leaves its one reminder at 10 minutes to this plugin's notification path (W1-21). Logins declares the
      // slot and looks it up, so it never reaches Agenda.
      { hook: LoginsRequestReminders, key: 'agenda' },
    ],
  },
});
