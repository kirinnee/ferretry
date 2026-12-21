/**
 * A ferret changing its own settings: `POST /v1/ferrets/:ferretId/settings`, the `ferret_settings` tool, and
 * `fy ferret model | effort | fast`. One change underneath (`daemon/lib/ferret-settings/`), three doors onto it.
 */
import { audit } from '@ferretry/core-gate/contract';
import { route, tool, verb } from '@ferretry/kernel/manifest';
import { FerretSettingsToolInputSchema } from '../../contract/ferret-settings.ts';
import { FLEET_CONFIGURE, fragment } from '../kit.ts';

/** Recorded on the audit log's general store: the ferret acted on and what kind of act (names and ids; the model is not a secret). */
const SETTINGS_CHANGED = audit('fleet.configured:ferret-settings');
const FERRET_OPTION = {
  flag: '--ferret <id>',
  help: 'another ferret (a lead may change its helpers; a ferret never its lead); defaults to the ferret this runs inside',
} as const;
const JSON_OPTION = { flag: '--json', help: 'print the receipt as JSON' } as const;

export default fragment({
  routes: [
    route('POST /v1/ferrets/:ferretId/settings', {
      naturallyIdempotent:
        'a ferret has one settings request at a time: while one waits or is being applied a new one is refused at once, never joined or typed twice; a request id the runtime control’s effect ledger already holds is refused as used',
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_CONFIGURE,
      noStore: true,
      audit: SETTINGS_CHANGED,
      guard: { none: 'the ferret id, a model name, an effort level and a fast switch; no pane text' },
    }),
  ],
  agentTools: [
    tool('ferret_settings', {
      // The route's own admission: an operator on fleet.configure. A Warden is neither, and a ferret is held to its lineage.
      minimum: 'operator',
      caller: 'any',
      capability: FLEET_CONFIGURE,
      audit: SETTINGS_CHANGED,
      guard: { none: 'the ferret id, a model name, an effort level and a fast switch; no pane text' },
      input: FerretSettingsToolInputSchema,
      summary:
        'Change your own model, thinking effort or fast mode (or a helper’s, with ferret). Mid-turn it is queued and applies when your terminal is ready for your next message (normally right after this turn). Codex fast mode is changed by the owner only. On Claude, turning fast mode on is held and the owner is told.',
    }),
  ],
  cli: [
    verb('ferret model <model>', {
      summary:
        'change the model a ferret runs on (applies when its terminal is ready for your next message (normally right after this turn))',
      args: [{ name: 'model', help: 'a model id its harness lists' }],
      options: [
        { flag: '--effort <level>', help: 'the reasoning effort to run it at, in the same change' },
        FERRET_OPTION,
        JSON_OPTION,
      ],
    }),
    verb('ferret effort <level>', {
      summary:
        'change how hard a ferret thinks (its reasoning effort); applies when its terminal is ready for your next message (normally right after this turn)',
      args: [{ name: 'level', help: 'a level the model takes, e.g. low, medium, high' }],
      options: [FERRET_OPTION, JSON_OPTION],
    }),
    verb('ferret fast <state>', {
      summary:
        'turn a ferret’s fast mode on or off; applies when its terminal is ready for your next message (normally right after this turn)',
      args: [{ name: 'state', help: 'on or off' }],
      options: [FERRET_OPTION, JSON_OPTION],
    }),
  ],
});
