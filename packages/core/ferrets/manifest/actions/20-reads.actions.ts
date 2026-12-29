/** Reading ferrets: the list, one ferret, its subtree and its live turns; `fy ps` and `fy status`. */
import { CAPABILITIES } from '@ferretry/core-gate/contract';
import { route, verb } from '@ferretry/kernel/manifest';
import { ferretRead, fragment } from '../kit.ts';

export default fragment({
  routes: [
    // R-0134: conditional (R501, R503); registered before the pattern below.
    // `keep`: the app holds this list sealed on the device and draws it at once on a reopen. At rest it is names, titles,
    // folders, states and launch notices, with no pane, vault or credential text (the guard below); sealed per machine and
    // wiped on unpair, refusal and a changed standing (docs/security/held-reads.md).
    ferretRead('GET /v1/ferrets', {
      compress: true,
      keep: true,
      audit: { skip: 'a fleet read records nothing' },
      guard: { none: 'ferret identity records: names, lineage, folders and states, no pane or vault text' },
    }),
    // Today's subtree API (G24): lineage is from the registry, excerpts are masked before truncation.
    ferretRead('GET /v1/ferrets/:ferretId/subtree', {
      audit: { skip: 'a subtree read records nothing, as today' },
      guard: { none: 'G24 masks whole excerpts through kernel.redaction before cutting; failures withhold excerpts' },
    }),
    // R-0135
    ferretRead('GET /v1/ferrets/:ferretId', {
      audit: { skip: 'a ferret read records nothing' },
      guard: { none: 'one ferret identity record' },
    }),
    // Why a ferret that waits in the start line has not started (the line's own sentence, `{ note }`; `{}` when it is not
    // waiting there): what `fy send`, `fy queue` and the app say of a message to it. For one whose first message was never sent,
    // `{ messageNotSent: true }`; `{ messageUnsure: true }` when its sending began and nothing proved it (`filesLost: true`: without its files). The same right as reading the ferret.
    ferretRead('GET /v1/ferrets/:ferretId/start-wait', {
      audit: { skip: 'a ferret read records nothing' },
      guard: {
        none: 'one fixed sentence of the start line, or a yes or two: no message, no pane, vault or credential text, no id or path',
      },
    }),
    // The ferret's turns and context as its state document stands now (`FerretLiveReadSchema`). It is a fleet read, so
    // a governed (remote) device needs the `fleet` use grant; an agent keeps v4's reach, as the ferret reads do.
    ferretRead('GET /v1/ferrets/:ferretId/live', {
      audit: { skip: 'a ferret read records nothing' },
      guard: { none: 'a turn count and a context percentage; no text' },
    }),
    // Who started, stopped and revived a ferret and why (the cause written before each act): ids, instants and one bounded
    // sentence, the same text the ferret's journal already keeps for a stop. `fy status` prints the latest.
    ferretRead('GET /v1/ferrets/:ferretId/causes', {
      audit: { skip: 'a ferret read records nothing' },
      guard: {
        none: 'actor kinds and ids, instants, a boot id and one bounded reason sentence; no pane or vault text',
      },
    }),
    // What a ferret reported with `signal done`, for `fy wait`: its words, masked WHOLE inside one redaction read before they are
    // cut to the bound (a masking that fails is a 503 and no text). Words a ferret wrote are fleet data, so a remote device asks
    // `fleet.use` like every ferret read; a ferret reads only its own and its helpers'.
    ferretRead('GET /v1/ferrets/:ferretId/result', {
      audit: { skip: 'a read of what a finished ferret reported records nothing' },
      guard: 'secrets',
    }),
    // A stopped ferret's STORED last screen (`FerretsApi.lastSnapshot`): what `fy status` and Info say a ferret that ended
    // on its own showed last. A screen is pane text, so it asks `terminal.use` of a remote device like the pane routes do,
    // is refused to a caller that may not touch the ferret before the file is opened, and is masked AGAIN on this read.
    route('GET /v1/ferrets/:ferretId/last-screen', {
      minimum: 'operator',
      caller: 'any',
      noStore: true,
      capability: { capability: CAPABILITIES.terminal, axis: 'use' },
      audit: { skip: 'a ferret read records nothing' },
      guard: 'secrets',
    }),
  ],
  cli: [
    verb('ps', {
      summary: 'list ferrets',
      args: [],
      options: [
        { flag: '--pack <label>', help: 'only the sessions in this pack', hidden: true },
        { flag: '-a, --all', help: 'include terminal sessions (completed/failed/stalled/stopped)' },
        { flag: '-l, --label <label>', help: 'only sessions started with this ownership label' },
        { flag: '--tag <tag>', help: 'only the ferrets with this tag' },
        { flag: '--json', help: 'print the selected sessions as JSON' },
      ],
    }),
    verb('status [id]', {
      summary: 'show one ferret in detail, or with --subtree a table of its helpers',
      args: [
        {
          name: 'id',
          help: 'session id or callsign (with --subtree: defaults to the calling session)',
          optional: true,
        },
      ],
      options: [
        {
          flag: '--subtree',
          help: 'one table of every live descendant (and those ended in the last 2h): model, state, task, PR and its last line',
        },
        { flag: '--json', help: 'print the session, or with --subtree its rows, as JSON' },
      ],
    }),
  ],
});
