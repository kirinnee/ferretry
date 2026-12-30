import { extraRoutes } from './manifest/routes.ts';
import { needs, uses, state, network, subscribes } from './manifest/ports.ts';
import { TurnEnded } from '@ferretry/plugin-conversation/contract';
import { appAction, definePlugin, panel, route, screen, settingsTab, verb } from '@ferretry/kernel/manifest';
import {
  ACTIONS_ROW_SLOT,
  AutoResumeDecide,
  FerretChanged,
  FerretSignal,
  FerretStopIntent,
} from '@ferretry/core-ferrets/contract';
import {
  cap,
  WARDEN_CONFIGURED_AUDIT,
  WARDEN_INVESTIGATED_AUDIT,
  WARDEN_LEFT_ALONE_AUDIT,
  WARDEN_RAN_AUDIT,
  WardenActed,
  WardenConfigChanged,
  WardenFlagged,
  WardenPort,
  WardenOpenStopsPort,
  WardenStopAcked,
  WardenStopNeedsOwner,
  DecisionPort,
  WARDEN_CONFIG,
  WARDEN_DIALOG_RULES,
  WardenDialogRulesClaude,
  WardenDialogRulesCodex,
} from './contract/index.ts';

const warden = cap('use');
const wardenConfigure = cap('configure');
const secrets = 'secrets' as const;

/**
 * Warden (§2.3): watches ferrets for trouble (a flag) and fixes or flags it (a remedy).
 *
 * The routes are today's `warden` mount, field for field. Reads are `authenticated` because a live warden reads its own
 * status to understand what it was sent to triage; running a sweep and changing settings are `operator` because they
 * spend, and a warden that could raise its own cap would escalate its own authority. `guard: 'secrets'` is declared
 * wherever a body can carry text read from a pane (flag details, reports, verdict reasons); today's mount had no such
 * declaration, so the port builds those bodies inside one `Redaction.read` (a new obligation of §7.3, not parity).
 *
 * No `wardenRemedy` on a route: today's mount declares none (the warden acts through its own token class on Ferrets'
 * routes). The remedies it may exercise are minted in `contract/policy.ts`; Ferrets' routes name them when they port.
 * There is no `fy warden` verb today, so none is declared.
 */
export default definePlugin({
  id: 'warden',
  title: 'Warden',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view'],
  words: [
    { word: 'flag', means: 'the warden noticing trouble', insteadOf: ['alert'] },
    { word: 'remedy', means: 'what the warden does about it', insteadOf: ['fix (for this)'] },
  ],

  needs: { ...needs },
  uses: { ...uses },
  provides: { warden: WardenPort, decisions: DecisionPort, openStops: WardenOpenStopsPort },

  actions: {
    routes: [
      route('GET /v1/warden/status', {
        minimum: 'authenticated',
        caller: 'any',
        capability: warden,
        noStore: true,
        audit: { skip: 'a read of status' },
        guard: secrets,
      }),
      route('GET /v1/warden/verdicts', {
        minimum: 'authenticated',
        caller: 'any',
        capability: warden,
        noStore: true,
        audit: { skip: 'a read of verdicts' },
        guard: secrets,
      }),
      route('GET /v1/warden/report', {
        minimum: 'authenticated',
        caller: 'any',
        capability: warden,
        noStore: true,
        audit: { skip: 'a read of one report' },
        guard: secrets,
      }),
      route('GET /v1/warden/agenda', {
        minimum: 'authenticated',
        caller: 'any',
        capability: warden,
        noStore: true,
        audit: { skip: 'a read of who needs you' },
        guard: secrets,
      }),
      route('POST /v1/warden/run', {
        minimum: 'operator',
        caller: 'any',
        capability: warden,
        noStore: true,
        audit: { record: WARDEN_RAN_AUDIT },
        guard: secrets,
        // A sweep is a real effect (`spawn: true` starts investigators): one per request id, then the first answer again (CORE-8b).
        idempotent: { via: 'kernel', reconcile: 'GET /v1/warden/status' },
      }),
      route('POST /v1/warden/investigate', {
        minimum: 'operator',
        caller: 'person',
        capability: warden,
        noStore: true,
        audit: { record: WARDEN_INVESTIGATED_AUDIT },
        guard: { none: 'answers a queue position and a sentence' },
        naturallyIdempotent:
          'a ferret holds one queue place (a repeat replaces it) and a running investigation is answered, never restarted',
      }),
      route('POST /v1/warden/leave', {
        minimum: 'operator',
        caller: 'person',
        capability: wardenConfigure,
        noStore: true,
        audit: { record: WARDEN_LEFT_ALONE_AUDIT },
        guard: { none: 'answers a blessing and a sentence' },
        naturallyIdempotent:
          'sets the ferret’s one blessing: a repeat only moves its expiry later and queues nothing more',
      }),
      route('GET /v1/warden/dialog/rules', {
        minimum: 'operator',
        caller: 'person',
        capability: warden,
        noStore: true,
        audit: { skip: 'a read of the screens Ferretry clears' },
        guard: { none: 'rule names and sentences the owner taught: no pane text' },
      }),
      route('POST /v1/warden/dialog/learn', {
        minimum: 'operator',
        caller: 'person',
        capability: wardenConfigure,
        noStore: true,
        audit: { record: WARDEN_CONFIGURED_AUDIT },
        guard: 'secrets',
        naturallyIdempotent:
          'learn only proposes (it replaces the waiting proposal); confirm consumes it, so a repeat finds nothing more to save',
      }),
      route('GET /v1/warden/config', {
        minimum: 'operator',
        caller: 'any',
        capability: warden,
        noStore: true,
        audit: { skip: 'a read of settings' },
        guard: { none: 'settings only' },
      }),
      route('PATCH /v1/warden/config', {
        minimum: 'operator',
        caller: 'person',
        capability: wardenConfigure,
        noStore: true,
        audit: { record: WARDEN_CONFIGURED_AUDIT },
        guard: { none: 'settings only' },
        naturallyIdempotent: 'sets settings values: the same patch twice leaves the same settings',
      }),
      route('POST /v1/warden/jev-key', {
        minimum: 'operator',
        caller: 'person',
        capability: wardenConfigure,
        noStore: true,
        audit: { record: WARDEN_CONFIGURED_AUDIT },
        guard: { none: 'names a reference, never a value' },
        naturallyIdempotent: 'names the one reference: naming it again changes nothing',
      }),
      ...extraRoutes,
    ],
    // `fy warden dialog learn`: teach Ferretry the way out of a screen it does not know (docs/harness-dialogs.md).
    cli: [
      verb('warden ack', {
        summary: 'take a stop over: say what happens now (or --needs-owner when only the owner can handle it)',
        args: [
          { name: 'numbers', help: 'the number or numbers of the stops, then the words in quotes', variadic: true },
        ],
        options: [
          {
            flag: '--needs-owner',
            help: 'you cannot take it: it goes UP to the next above, and the program raises the owner item when none is left; the words say why',
          },
          { flag: '--json', help: 'print the answer instead of the sentence' },
        ],
      }),
      verb('warden stops', {
        summary: "the Warden's open points: what was stopped, who was asked, who took it over",
        args: [],
        options: [{ flag: '--json', help: 'print the protocol payload instead of the human rendering' }],
      }),
      verb('warden dialog learn', {
        summary:
          'teach Ferretry a harness screen a ferret is parked on: read its proposed rule, then save it with --confirm',
        args: [{ name: 'ferret', help: 'the ferret parked on the screen (callsign or id)' }],
        options: [
          { flag: '--confirm', help: 'save the rule the last learn of this ferret proposed (your yes)' },
          {
            flag: '--row <number>',
            help: 'press this row instead of the one proposed (a row that grants is held, never saved)',
          },
          { flag: '--json', help: 'print the protocol payload instead of the human rendering' },
        ],
      }),
    ],
    // Today's ferret Actions menu row ("Ask the Warden to investigate now…"), contributed rather than written in.
    app: [
      appAction('ask-warden', {
        on: 'ferret',
        label: 'Ask the Warden to investigate now…',
        calls: 'POST /v1/warden/investigate',
      }),
    ],
  },

  // The Warden's two places on a computer's first page: the ferrets that wait on the owner, and when they were last checked:
  // the recent results are on the Warden page.
  ui: {
    screens: [screen('warden', { path: 'warden', nav: { label: 'Warden', icon: 'shield', order: 60 } })],
    panels: [
      panel('home.needs', { id: 'warden-needs', order: 30 }),
      panel('home.foot', { id: 'warden-foot', order: 20 }),
      // Ferrets' own pages: the Warden's word about a ferret in its Info, and its row in the Actions ▾ menu.
      panel('ferret.side', { id: 'ferret-warden', order: 30 }),
      // Why a ferret is stopped, or the stuck-ladder step it is on, beside Ferrets' own status (order 20).
      panel('ferret.toolbar', { id: 'ferret-why', order: 21 }),
      panel(ACTIONS_ROW_SLOT, { id: 'ask-warden-row', order: 90 }),
      // The first-run step's body (the setup flow offers this slot): one simple page, not the Settings tab.
      panel('onboarding.step', { id: 'onboarding-step', order: 60 }),
      // The same offer as one card on the setup's closing page (subject `warden.offer`): Express keeps its one press.
      panel('onboarding.step', { id: 'onboarding-offer', order: 61 }),
    ],
    settings: [settingsTab('warden', { icon: 'shield', group: 'supervision', label: 'Warden', order: 60 })],
  },

  data: {
    state: [...state],
    config: [WARDEN_CONFIG, WARDEN_DIALOG_RULES],
    readModels: ['flags', 'verdicts', 'agenda', 'config'],
    publishes: [WardenFlagged, WardenActed, WardenConfigChanged, WardenStopAcked, WardenStopNeedsOwner],
    subscribes,
  },

  // A screen a person taught Ferretry is a screen of their work: its frame is owner-only and pinned by identity.
  privacy: { private: ['dialog-frames', 'episode-key.json'] },

  // The built-in dialog rules are the harness plugins' (`warden.dialog-rules.<harness>`): each takes its hook, this plugin
  // OFFERS them and reads what is provided (the Runtimes' component sources are the same shape).
  hooks: {
    takes: [
      { hook: AutoResumeDecide, priority: 100 },
      { hook: FerretChanged },
      { hook: FerretSignal },
      { hook: FerretStopIntent },
      { hook: TurnEnded },
    ],
    offers: [{ hook: WardenDialogRulesClaude }, { hook: WardenDialogRulesCodex }],
  },

  // One daemon-side page, ASKED in the setup rail (it answered itself before, so nobody saw it); its group is the plugin title. The id stays `warden` so an answer recorded before r10 still counts.
  onboarding: [
    {
      id: 'warden',
      title: 'Let the Warden watch your ferrets?',
      order: 60,
      side: 'daemon',
      group: 'Warden',
      stepHost: true,
    },
  ],
  // What waits for the owner is asked, not only thought; WHERE they read is said by the agenda's text (or the chat's, Asks). `role: 'lead'`: a helper
  // reports to its lead, never to the owner (its Sub-ferret text says so).
  instructions: [{ id: 'reaching-owner', text: 'instructions/reaching-owner.md', when: { role: 'lead' } }],
  doctor: ['warden-sweep', 'warden-self-watch'],
  // It reads reports and the Jev guard model over the network; it starts wardens (ferrets) through Ferrets, not a process.
  permissions: { roots: [], network: [...network], spawn: [], secrets: ['JEV_API_KEY'] },
});
