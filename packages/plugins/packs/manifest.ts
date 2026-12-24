import { AUDIT_KINDS, cap } from '@ferretry/core-gate/contract';
import { ACTIONS_ROW_SLOT, FerretsPort, LaunchParts, StartDecide } from '@ferretry/core-ferrets/contract';
import { definePlugin, panel, route, settable, settingsTab, verb } from '@ferretry/kernel/manifest';
import {
  CONVERSATION_MODES_SLOT,
  CONVERSATION_ROW_SLOT,
  ConversationPort,
} from '@ferretry/plugin-conversation/contract';
import { MailboxPort } from '@ferretry/core-mailbox/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { RuntimesPort } from '@ferretry/plugin-runtimes/contract';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import {
  DEFAULT_PACK_CONFIG,
  MAX_ROUTING_PROMPT_CHARS,
  PACK_MAX_DEPTH_CEILING,
  PACK_REPLACED,
  PACK_RUNS,
  PACK_SWITCHES,
  PACKS,
  PACKS_CONFIG,
  PACKS_WORDS,
  PacksPort,
  packConfigure,
  packUse,
} from './contract/index.ts';

/**
 * Packs (§2.3): leads start helpers on the right model, within limits.
 *
 * Routes are today's `pack` mount, descriptor for descriptor. Two paths moved: the three per-ferret ones
 * (`/v1/sessions/:sessionId/…` renamed `/v1/ferrets/:ferretId/…`, §1.4) and `…/subtree`, whose word is the lead's PACK now
 * (§1.2), so `GET /v1/ferrets/:ferretId/pack` is the pack table and `PATCH` on the same path is the ferret's own switch.
 * `POST /v1/recommend` (R-0321, the account recommender) is still declared by Runtimes on this base, at that path; the
 * placement lists it with Packs, so where it lives is the lead's to settle (ports-pending). `fy new` is Ferrets' verb and
 * `fy wait` Conversation's: Packs starts no helper and waits on none.
 *
 * `guard: 'secrets'` on the three routes that carry text a ferret wrote (a result, a pack table's last lines, a Clean up
 * run's rewrite): their bodies are built inside one `Redaction.read` (§7.3), and a rewrite is masked before it is kept. The other answers are model ids, runtime and login NAMES,
 * readiness and quota; the routing prompt is the owner's words.
 *
 * It shapes a start only through `start.decide` (admission: depth and how many children a parent may have, whichever
 * command started the child) and `launch.parts` (the `FY_PACK` switch and the routing line a launch carries, which
 * Ferrets cannot ask a plugin's port for). Usage, Logins and Runtimes are optional: with Runtimes off there are no recommendations, with Logins or Usage off no quota is known.
 */
export default definePlugin({
  id: PACKS,
  title: 'Packs',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command', 'view'],
  words: PACKS_WORDS,

  needs: { ferrets: FerretsPort },
  // Conversation is optional: the Pack card is drawn in its transcript, and with Conversation off there is no transcript.
  uses: {
    usage: UsagePort,
    runtimes: RuntimesPort,
    logins: LoginsPort,
    conversation: ConversationPort,
    // Optional: the pack page's message diagram reads who wrote to whom from Mailbox; with it off the diagram says so.
    mailbox: MailboxPort,
  },
  provides: { packs: PacksPort },

  actions: {
    routes: [
      route('GET /v1/pack', {
        minimum: 'operator',
        caller: 'any',
        capability: packUse,
        noStore: true,
        audit: { skip: 'a read of settings and the models usable now' },
        guard: { none: 'settings, the routing prompt, model ids and quota words; no pane text' },
      }),
      route('GET /v1/pack/inventory', {
        minimum: 'operator',
        caller: 'any',
        capability: packUse,
        noStore: true,
        audit: { skip: 'a read of what Clean up is shown' },
        guard: { none: 'runtime and login names, readiness and quota; never a credential' },
      }),
      route('POST /v1/pack/routing/clean-up', {
        minimum: 'operator',
        caller: 'person',
        // c58-sec3 r1: a clean-up starts a ferret, so it asks what `POST /v1/ferrets` asks.
        capability: cap('fleet', 'configure', { promptsAsUse: true }),
        noStore: true,
        audit: { record: AUDIT_KINDS['session.opened'] },
        guard: { none: 'answers a run id and a sentence' },
      }),
      route('GET /v1/pack/routing/jobs/:jobId', {
        minimum: 'operator',
        caller: 'any',
        capability: packUse,
        noStore: true,
        audit: { skip: 'a read of one run' },
        guard: 'secrets',
      }),
      route('POST /v1/pack/routing/accept', {
        minimum: 'operator',
        caller: 'person',
        capability: packConfigure,
        noStore: true,
        audit: { record: AUDIT_KINDS['fleet.configured'] },
        guard: { none: 'answers a sentence' },
      }),
      route('POST /v1/pack/routing/undo', {
        minimum: 'operator',
        caller: 'person',
        capability: packConfigure,
        noStore: true,
        audit: { record: AUDIT_KINDS['fleet.configured'] },
        guard: { none: 'answers a sentence' },
      }),
      route('POST /v1/pack/recommend', {
        minimum: 'operator',
        caller: 'any',
        capability: packUse,
        noStore: true,
        audit: { skip: 'a read: it starts nothing' },
        guard: { none: 'the routing prompt and model ids; no pane text' },
      }),
      route('GET /v1/ferrets/:ferretId/pack', {
        minimum: 'operator',
        caller: 'any',
        capability: packUse,
        noStore: true,
        audit: { skip: 'a read of a lead’s pack table' },
        guard: 'secrets',
      }),
      route('GET /v1/ferrets/:ferretId/pack/events', {
        minimum: 'operator',
        caller: 'any',
        capability: packUse,
        noStore: true,
        audit: { skip: 'a read of a lead’s pack state changes' },
        guard: { none: 'ferret names, state words and PR numbers only; no ferret text' },
      }),
      route('GET /v1/ferrets/:ferretId/pack/messages', {
        minimum: 'operator',
        caller: 'any',
        capability: packUse,
        noStore: true,
        audit: { skip: 'a read of who wrote to whom in a lead’s pack' },
        guard: { none: 'ferret names, times and outcome words only; no message text is ever returned' },
      }),
      route('PATCH /v1/ferrets/:ferretId/pack', {
        minimum: 'operator',
        caller: 'person',
        noStore: true,
        audit: { skip: 'not recorded today (docs/audit.md has no pack row)' },
        guard: { none: 'a ferret summary and one sentence' },
      }),
    ],
    cli: [
      verb('recommend [task...]', {
        summary: 'the routing prompt and the models that can run a piece of work here now (Pack mode)',
        args: [
          {
            name: 'task',
            help: 'the part to hand to a sub-ferret (echoed back; nothing is matched against it)',
            optional: true,
            variadic: true,
          },
        ],
        options: [{ flag: '--json', help: 'print the payload' }],
      }),
      verb('pack [id]', {
        summary:
          'a table of every live ferret in a pack: model, state, task and its last line (defaults to the calling ferret)',
        args: [{ name: 'id', help: 'a ferret in the pack; defaults to the calling ferret', optional: true }],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('guide', { summary: 'the routing prompt Pack mode picks helper models with', args: [] }),
      verb('guide show', {
        summary: 'the routing prompt in effect, where it came from, and whether a clean-up can be undone',
        args: [],
        options: [{ flag: '--json', help: 'print the routing prompt' }],
      }),
      verb('guide inventory', {
        summary: 'what Clean up is shown: every runtime, its models, readiness and quota, and every model',
        args: [],
        options: [{ flag: '--json', help: 'print the inventory' }],
      }),
      verb('guide clean-up', {
        summary:
          'have a short-lived ferret rewrite the routing prompt to fit (one model run), then review it as a diff',
        args: [],
        options: [
          { flag: '--prompt <text>', help: 'the rough prompt to clean up (default: the one in effect)' },
          { flag: '--prompt-file <file>', help: 'read the rough prompt from a file' },
          {
            flag: '--runtime <runtime>',
            help: 'run it on this runtime (default: the ready one with the most quota left)',
          },
          { flag: '--model <model>', help: "run it on this model (default: the runtime's own)" },
          { flag: '-y, --apply', help: 'accept the rewrite as soon as it is checked' },
          { flag: '--json', help: 'print the run and its checked rewrite' },
        ],
      }),
      verb('guide write', {
        summary: 'have a short-lived ferret write the routing prompt from a short idea (one model run), then review it',
        args: [],
        options: [
          {
            flag: '--idea <text>',
            help: 'what you want, in your words, up to 4,000 characters ("cheap models for chores, Opus for planning"); optional',
          },
          {
            flag: '--runtime <runtime>',
            help: 'run it on this runtime (default: the ready one with the most quota left)',
          },
          { flag: '--model <model>', help: "run it on this model (default: the runtime's own)" },
          { flag: '-y, --apply', help: 'accept the prompt as soon as it is checked' },
          { flag: '--json', help: 'print the run and its checked prompt' },
        ],
      }),
      verb('guide accept <run>', {
        summary: 'write a run’s checked rewrite as the routing prompt (undo puts the old one back)',
        args: [{ name: 'run', help: 'the run id guide clean-up or guide write printed' }],
      }),
      verb('guide undo', { summary: 'put back the routing prompt the last accepted clean-up replaced', args: [] }),
    ],
  },

  ui: {
    screens: [],
    // Settings › Agents › Pack mode: the switch, who decides, the limits, the probe and the routing prompt.
    settings: [settingsTab('pack', { icon: 'users', group: 'agent-settings', label: 'Pack mode', order: 40 })],
    // What a person can change by asking a ferret (`fy setting`): keys of `packs.yaml`. More helpers than before waits for the owner.
    settables: [
      settable('helpers.routing', {
        where: 'computer',
        title: 'Which model helpers use',
        says: ['helper', 'helpers', 'model', 'models', 'pack', 'routing', 'sub-ferret', 'use'],
        value: { kind: 'text', maxLength: MAX_ROUTING_PROMPT_CHARS },
        note: 'It is one text for all kinds of work: read it first and keep every rule the person did not mention. It counts for ferrets started or restarted from now on.',
        stored: { file: 'packs.yaml', key: ['routing', 'prompt'], clears: [['routing', 'suggested']] },
        page: { tab: 'pack' },
      }),
      settable('helpers.at-once', {
        where: 'computer',
        title: 'Helpers at once',
        says: ['helper', 'helpers', 'pack', 'many', 'parallel', 'sub-ferret'],
        value: { kind: 'number', min: 0, max: 100, step: 1, less: 'fewer', more: 'more' },
        note: 'For a ferret a person talks to; one that works alone has its own limit.',
        stored: {
          file: 'packs.yaml',
          key: ['limits', 'interactiveChildren'],
          unset: String(DEFAULT_PACK_CONFIG.limits.interactiveChildren),
        },
        page: { tab: 'pack' },
      }),
      settable('helpers.depth', {
        where: 'computer',
        title: 'Helpers of helpers',
        says: ['helper', 'helpers', 'pack', 'depth', 'deep', 'levels'],
        value: { kind: 'number', min: 1, max: PACK_MAX_DEPTH_CEILING, step: 1, less: 'less', more: 'more' },
        note: '1: a helper starts none of its own. 2: it may, and those may not.',
        stored: {
          file: 'packs.yaml',
          key: ['limits', 'maxDepth'],
          unset: String(DEFAULT_PACK_CONFIG.limits.maxDepth),
        },
        page: { tab: 'pack' },
      }),
    ],
    panels: [
      // The Pack view: one ferret's family, as a Graph (a tree drawn downwards) or a List. It stands in the default side panels and also opens from "+" and the ferret menu.
      panel('ferret.side', { id: 'pack', order: 41 }),
      // "Open Pack" in a ferret's menu (Ferrets' `ferrets.actions-row` slot).
      panel(ACTIONS_ROW_SLOT, { id: 'pack-row', order: 35 }),
      // The Pack mode switch for one ferret, in its Modes menu with Agenda mode and the other modes.
      panel(CONVERSATION_MODES_SLOT, { id: 'pack-mode', order: 65 }),
      // The Pack card, beside a transcript row that holds a Pack command (Conversation's `conversation.row` slot).
      panel(CONVERSATION_ROW_SLOT, { id: 'pack-call', order: 40 }),
    ],
  },

  data: {
    state: [PACK_RUNS, PACK_REPLACED, PACK_SWITCHES],
    config: [PACKS_CONFIG],
    readModels: ['view', 'recommend', 'routingLine', 'instructed', 'result', 'table'],
  },

  hooks: { takes: [{ hook: StartDecide }, { hook: LaunchParts }] },

  // No root, host or secret: a finished ferret's summary is read through Ferrets (`FerretsApi.summary`), Clean up refuses
  // to start while no folder for its ferret is handed to Pack mode, and the probe and the clean-up ferret run through
  // Runtimes and Ferrets.
  // Jev's ranking went with `fy new` (it ranked only `new --auto`), so nothing here calls out or spends.
  // `checkDirectory`: the temporary-folder check resolves each temporary root through its links, read-only.
  permissions: { roots: [], network: [], spawn: [], secrets: [], checkDirectory: true },
});
