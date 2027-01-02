import type { PageLifetime } from '../pages/lifetime.ts';
import type { KernelPorts, Op, Picture, TargetRef } from '@ferretry/kernel/contract';
import { agentControlRefusal, ApiError } from '@ferretry/kernel/contract';
import { heldOrMasked, PageHeld } from '../holds/index.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { originOnly, type SealedGate, SealedRefusal, sealedWithheld, selectorsOf } from '../sealed/gate.ts';
import { hostOfOrigin } from '../sealed/page-guards.ts';
import { acted, browserTarget, pageTarget, writeAct } from '../pages/acts.ts';
import {
  type BrowserActGuard,
  type BrowserGuardPage,
  type BrowserFileAction,
  type BrowserPageAction,
  BrowserSessionError,
  type BrowserSubsystem,
  pendingDialogOf,
} from '../pages/service.ts';
import { NON_TYPING_KEYS } from '../target/sign-in/watch.ts';
import type { BrowserActionResult, BrowserDownloadNotice, BrowserStatus } from '../../contract/wire/browser.ts';
import {
  BROWSER_WAIT_DEFAULT_MS,
  BROWSER_WAIT_SLICE_MS,
  type BrowserDialogInfo,
  type BrowserEmulation,
  type BrowserPageLifecycleRequest,
  type BrowserWaitCondition,
} from '../../contract/wire/page-lifecycle.ts';
import type { SurfaceOpener } from '../../contract/wire/surface.ts';
import {
  type BrowserElementTarget,
  type BrowserTargetFields,
  browserReadModeOf,
  browserTargetOf,
} from '../../contract/wire/target.ts';
import { BrowserTransportError } from '../worker/protocol.ts';
import { type ChromeAsked, chromeSentence } from '../chrome-question/service.ts';
import type { SurfaceControl } from './control.ts';
import { DEFAULT_BROWSER_IDENTITY, type SurfaceControlRequest } from '../../contract/index.ts';
import type { AgentSurface, SurfaceControlView, SurfaceController } from '../../contract/wire/control.ts';
import type { BrowserFiles } from './files.ts';
import { sizeWords } from './files-policy.ts';
import { AGENT_TOOL_MAX_OUTPUT_CHARS } from '../../contract/wire/tool-limits.ts';
import type { ProtectionWindows } from '../pages/pairing-screen-guard.ts';
import { pairingScreenGuard } from './pairing-screen.ts';
import { type CheckSolver, HUMAN_CHECK_NOTE, solveCheck } from '../challenges/solver.ts';
import { identityOfPageId } from '../pages/page-id.ts';
import type { LoginRecovery } from './recovery.ts';
import type { Outcome, RecoveryControl } from './recovery-page.ts';
import { settledWhen } from './settle.ts';
import { hostOf, surfaceOf } from './surface-facts.ts';
import type { ResolvedSurface, ToolCaller } from './types.ts';
import { maskedPageText } from '../masked-text.ts';
import type { BrowserToolCall } from '../../contract/wire/tool-call.ts';
import type { TabAct } from './sign-in-drive.ts';
import { announcing } from './counted-act.ts';
import { actOf } from './tab-act.ts';

/**
 * THE BROWSER TOOLS: today's `AgentToolService`, its `browser.*` half, moved.
 *
 * ONE PATH FOR EVERY CALLER, AND EVERY CHECK ON IT. A ferret and a person reach the same method; what differs is
 * decided from the {@link ToolCaller} the half DERIVED from the kernel-stamped standing, never from the call:
 *
 * 1. a ferret is asked the machine's "What agents may control" switches (Browsers, and Files for the file tools);
 *    Page scripts are asked for every caller;
 * 2. the page is looked up inside the caller's own session only — a name from another is simply not there;
 * 3. a ferret acts only on a page IT opened, one a person handed to it, or a popup of those;
 * 4. a ferret is refused a page a person has taken over, checked again inside that page's own queue;
 * 5. every act runs through `kernel.act` with its `Op` (§4.7): the Vault's `InputHolds` decides inside the page's
 *    queue immediately before it, and a write-only act answers an `Ack` (`closeAck`), never page text;
 * 6. what a page says — its text, its address, a dialog's words, a download's name — is a `read`, masked under one
 *    `Redaction.read` for agent and person alike (S16). After a write, where the page is now and what it is showing is
 *    read back as a SEPARATE `read` act, so a hold that refuses reads gets nothing but "Done".
 *
 * The audit record of every act is the kernel's (`agent.tool`, the descriptor's `audit`).
 */

export type BrowserToolErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'conflict'
  | 'forbidden'
  | 'taken_over'
  | 'capacity'
  | 'unavailable'
  | 'upstream_failed';

export class BrowserToolError extends Error {
  constructor(
    readonly code: BrowserToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BrowserToolError';
  }
}

/** A refusal of the sealed gate: a sentence of Ferretry's own, which names no page word and is passed on as it is. */
class SealedToolError extends BrowserToolError {
  constructor(message: string) {
    super('forbidden', message);
    this.name = 'SealedToolError';
  }
}

/** What one call knows while it runs: who asked, and whether the page it works on holds a sealed value. */
interface CallScope {
  readonly agent: boolean;
  readonly ferret: string;
  covered: boolean;
}

/** What the sealed gate needs to know of a page tool that does not come through `call`: its tool and every selector it names. */
interface SealedFacts {
  readonly tool: BrowserToolCall['tool'];
  readonly selectors: readonly string[];
}

/** A browser tool's answer before it becomes MCP text (today's `AgentToolResult`, its browser fields). */
export interface BrowserToolAnswer {
  readonly summary: string;
  readonly output?: string;
  readonly surfaces?: readonly AgentSurface[];
  readonly matched?: boolean;
  readonly picture?: Picture;
}

/** "What agents may control" (Ferrets' machine switches). */
export interface AgentControlPolicy {
  allows(ferret: string, kind: 'browser' | 'files' | 'scripts'): Promise<boolean>;
}

/** Who each page signs in (part b's `TypedIdentities`, I154/I155). */
interface TypedIdentityLedger {
  typed(sessionId: string, pageId: string, host: string, text: string): void;
  seen(sessionId: string, pageId: string, host: string | undefined): void;
  landed?(pageId: string, url: string | undefined, lifetime: string): void;
  cleared(sessionId: string, pageId: string): void;
  forget(sessionId: string): void;
}

/** The page an act touched, as the Vault's sign-in lock groups acts (today's `ActedPage`; `VaultApi.pageActed`). */
export interface ActedPage {
  readonly id: string;
  readonly incognito?: true;
  readonly openerId?: string;
  readonly hosts?: readonly string[];
}

/**
 * Today's `loginActs`: told BEFORE a ferret's call that may change a page runs (`script`: a page script), and placed on
 * the page it touched once the call is over (`undefined`: every page). Bound to `VaultApi.pageActed` (I98–I100).
 */
interface PageActs {
  acted(sessionId: string, script: boolean): { placed(page: ActedPage | undefined): void } | undefined;
}

/**
 * The tools whose call changes no page, so they tell the sign-in lock nothing (today's `LEAVES_SURFACES`, its browser
 * part; `browser.tabs` listing is checked by its action).
 */
const LEAVES_PAGES: ReadonlySet<BrowserToolCall['tool']> = new Set([
  'browser.list',
  'browser.read',
  'browser.screenshot',
  'browser.wait_for',
  'browser.console',
  'browser.network',
  'browser.pdf',
]);

/** Whether a call may change a page (today's `actsOn`, for pages). */
const actsOnPage = (call: BrowserToolCall): boolean =>
  !LEAVES_PAGES.has(call.tool) && !(call.tool === 'browser.tabs' && call.action === 'list');

/** Where a page script ran, for the Vault's standing fill rules (today's `scriptedOrigins`). */
interface ScriptedOrigins {
  running?(): () => void;
  scriptedOn(host: string | undefined): void;
}

export interface BrowserToolPorts {
  readonly browser: Pick<
    BrowserSubsystem,
    'status' | 'openPage' | 'actOnPage' | 'filesOnPage' | 'scriptOnPage' | 'closePage' | 'lifecycleOnPage' | 'adoptPage'
  > &
    /** Which sites a page and its frames are on now, for a listing's metadata: without it the address alone is asked. */
    Partial<Pick<BrowserSubsystem, 'pageHosts' | 'pageLifetime'>> & {
      /** The computer a page of this name was opened on, when that was not this one. */
      stoodOn?(sessionId: string, name: string): string | undefined;
    };
  readonly control: SurfaceControl;
  readonly kernel: Pick<KernelPorts, 'act' | 'redaction' | 'clock'>;
  readonly policy: AgentControlPolicy;
  readonly files: BrowserFiles;
  /** The command-line client's name, for a refusal that tells the owner the command to type. */
  readonly binaryName: string;
  /** When a credential was live and which origins are the app's: the evidence an agent's content act is held to. */
  readonly protection: ProtectionWindows;
  readonly typedIdentities?: TypedIdentityLedger;
  /** Which identity holds a site, and a login page signed back in (W-124 U7). */
  readonly recovery?: LoginRecovery;
  readonly scriptedOrigins?: ScriptedOrigins;
  /** Told of every page act a ferret makes, before it runs (the Vault's sign-in lock, I99 and I100). */
  readonly pageActs?: PageActs;
  /** Which pages hold a sealed value, and whether a clipboard capture is running (docs/secure-copy.md). */
  readonly sealed?: SealedGate;
  /** Solves a token check a page shows when stealth is in effect (B5 D7); absent, a check is the owner's alone. */
  readonly captcha?: CheckSolver;
  /** The owner's question when a ferret finds no Chrome (absent: the ferret keeps its old words). */
  readonly chromeQuestion?: ChromeAsked;
  /** Told when a person takes a page over, so a secure paste still waiting for it is refused at once (P2-5). */
  readonly takeovers?: {
    landed(sessionId: string, keys: readonly string[]): Promise<void>;
  };
  /** A person's takeover of a tab, on the list a sign-in run is judged on ("nobody but the Vault acted"); every write is counted at the kernel seam (`counted-act.ts`). */
  readonly tabActs?: { record(key: string, act: TabAct): void };
  /** The tabs a sign-in run holds now: a refused call on one says so in the run's words. */
  readonly signInHolds?: { has(page: string): boolean };
}

/** The tools that change what a person would see, and so put up the driving marker. */
const DRIVING_TOOLS: ReadonlySet<BrowserToolCall['tool']> = new Set([
  'browser.eval',
  'browser.open',
  'browser.navigate',
  'browser.click',
  'browser.type',
  'browser.upload',
  'browser.hover',
  'browser.drag',
  'browser.mouse',
  'browser.press',
  'browser.scroll',
  'browser.select',
  'browser.check',
  'browser.fill_form',
  'browser.highlight',
]);

/** The browser tools that act on a page (every browser tool but list, open, close and ask_owner). */
type PageToolName =
  | 'browser.navigate'
  | 'browser.click'
  | 'browser.type'
  | 'browser.read'
  | 'browser.screenshot'
  | 'browser.hover'
  | 'browser.drag'
  | 'browser.mouse'
  | 'browser.press'
  | 'browser.scroll'
  | 'browser.select'
  | 'browser.check'
  | 'browser.fill_form'
  | 'browser.highlight';

/**
 * The page tools whose failure under a hold answers with the hold (today's `PAGE_PICTURES` and `PAGE_TEXT`): they hand
 * back a picture of a page or what it says, and a failure can carry that as well as a result can.
 */
const HOLD_ANSWERED_TOOLS: ReadonlySet<BrowserToolCall['tool']> = new Set([
  'browser.screenshot',
  'browser.pdf',
  'browser.highlight',
  'browser.read',
  'browser.eval',
  'browser.console',
  'browser.network',
  'browser.wait_for',
]);

/** The tools that move a file between a page and the session's folder: they need the `files` switch as well as `browser`. */
const FILE_TOOLS: ReadonlySet<BrowserToolCall['tool']> = new Set(['browser.upload', 'browser.download', 'browser.pdf']);

/** Each tool's `Op` (§4.7; the manifest names the same). */
const TOOL_OPS: Readonly<Record<BrowserToolCall['tool'], Op>> = {
  'browser.list': 'read',
  'browser.open': 'open',
  'browser.navigate': 'navigate',
  'browser.click': 'press',
  'browser.type': 'type',
  'browser.read': 'read',
  'browser.screenshot': 'picture',
  'browser.dialog': 'press',
  'browser.tabs': 'read',
  'browser.wait_for': 'wait',
  'browser.console': 'read',
  'browser.network': 'read',
  'browser.emulate': 'navigate',
  'browser.upload': 'fill',
  'browser.download': 'read',
  'browser.pdf': 'picture',
  'browser.hover': 'press',
  'browser.drag': 'press',
  'browser.mouse': 'press',
  'browser.press': 'press',
  'browser.scroll': 'press',
  'browser.select': 'fill',
  'browser.check': 'fill',
  'browser.fill_form': 'fill',
  'browser.highlight': 'picture',
  'browser.eval': 'script',
  'browser.close': 'close',
  'browser.ask_owner': 'read',
};

/** A page's text as it came back, before redaction: what was read, where the page is now, what its dialog says, and the names its downloads suggested. */
interface PageReading {
  readonly url?: string;
  readonly text?: string;
  readonly dialog?: string;
  /** File names a page suggested for its downloads. */
  readonly names?: readonly string[];
}

type PageRows = BrowserStatus['pages'];

/** The tools that read or change a page's life — a dialog, a wait, its logs, its device. */
type LifecycleCall = Extract<
  BrowserToolCall,
  {
    readonly tool: 'browser.dialog' | 'browser.wait_for' | 'browser.console' | 'browser.network' | 'browser.emulate';
  }
>;

type LifecycleSend = (
  request: BrowserPageLifecycleRequest,
) => ReturnType<BrowserToolPorts['browser']['lifecycleOnPage']>;

/** How far up a popup's opener chain ownership is followed. */
const MAX_OPENER_DEPTH = 8;
/** How often, and for how long at most (the profile lock's own hold limit), a handed-over page is checked for coming back. */
const HAND_BACK_POLL_MS = 2_000;
const HAND_BACK_CAP_MS = 10 * 60_000;

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

/** A surface as a person writes it: `%browser:app`. */
const surfaceReference = (key: string): string => `%browser:${key}`;

/** Whether this agent opened the surface itself — the attestation the daemon recorded, never a claim. */
const openedByAgent = (openedBy: SurfaceOpener | undefined, sessionId: string): boolean =>
  openedBy?.by === 'agent' && openedBy.sessionId === sessionId;

/** Keeps the tail of a log: the newest output is what matters. */
function clipOutput(text: string, limit: number = AGENT_TOOL_MAX_OUTPUT_CHARS): string {
  return text.length <= limit ? text : text.slice(text.length - limit);
}

/** Keeps the START of a page's accessibility tree or snapshot, on a line boundary. */
function clipReading(text: string, limit: number = AGENT_TOOL_MAX_OUTPUT_CHARS): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const lastLine = head.lastIndexOf('\n');
  return lastLine > 0 ? head.slice(0, lastLine) : head;
}

/** Today's `CONTROL_SETTING`, for the kinds this half asks. */
const CONTROL_SETTING = { browser: 'Browsers', files: 'Files' } as const;

/** The plain sentence an agent is told when the machine's settings switch a kind of control off. */
function controlRefusal(kind: 'browser' | 'files'): string {
  const setting = CONTROL_SETTING[kind];
  return `This machine does not let agents control ${setting.toLowerCase()}: "What agents may control › ${setting}" is off in this machine's settings. Ask the person to turn it on if you need it.`;
}

/** What an agent is told when it asks for `browser.eval` and the owner has not turned Page scripts on. */
function pageScriptsRefusal(binaryName: string): string {
  return `browser.eval is off on this machine: "What agents may control › Page scripts" is off, and only the owner can turn it on — in the app (Settings › this machine › What agents may control › Page scripts), with \`${binaryName} machine set agent-control scripts on\`, or with agentControl.pageScripts: true in machine.yaml. Turning it on waits for their confirmation, because a page script can read what a page holds, sign-ins on the shared profile included. Ask them if you need it; the other browser tools work without it.`;
}

export class BrowserTools {
  private readonly scope = new AsyncLocalStorage<CallScope>();

  constructor(private readonly ports: BrowserToolPorts) {}

  async call(caller: ToolCaller, call: BrowserToolCall): Promise<BrowserToolAnswer> {
    const scope: CallScope = { agent: caller.kind === 'agent', ferret: caller.sessionId, covered: false };
    return await this.scope.run(scope, async () => await this.callIn(caller, call));
  }

  /** A failure in this domain's words; a ferret's launch that found no Chrome gets the one sentence of the Chrome question. */
  private async failure(error: unknown): Promise<BrowserToolError | undefined> {
    const said = chromeSentence(error, this.scope.getStore(), this.ports.chromeQuestion);
    return said === undefined ? translate(error) : new BrowserToolError('unavailable', said);
  }

  private async callIn(caller: ToolCaller, call: BrowserToolCall): Promise<BrowserToolAnswer> {
    let note: { placed(page: ActedPage | undefined): void } | undefined;
    const seen: { surface?: ResolvedSurface } = {};
    try {
      // Every browser tool needs the Browsers switch, listing what is open included (today's `switchOf` maps every
      // `browser.*` tool to `'browser'`): a page's title and address are what the switch keeps from an agent.
      if (caller.kind === 'agent' && !(await this.ports.policy.allows(caller.sessionId, 'browser')))
        throw new BrowserToolError('forbidden', controlRefusal('browser'));
      if (
        caller.kind === 'agent' &&
        FILE_TOOLS.has(call.tool) &&
        !(await this.ports.policy.allows(caller.sessionId, 'files'))
      )
        throw new BrowserToolError('forbidden', controlRefusal('files'));
      // Page scripts are the owner's to allow for EVERY caller: a paired device with the browser grant
      // must not read the shared profile's sign-ins through a script while the owner has them off.
      if (call.tool === 'browser.eval' && !(await this.ports.policy.allows(caller.sessionId, 'scripts')))
        throw new BrowserToolError('forbidden', pageScriptsRefusal(this.ports.binaryName));
      // Told BEFORE anything runs, for a ferret's call that may change a page: a sign-in's after-submit facts the
      // ferret could have steered are not kept. Until the call ends it counts on every page (I100).
      if (caller.kind === 'agent' && actsOnPage(call))
        note = this.ports.pageActs?.acted(caller.sessionId, call.tool === 'browser.eval') ?? undefined;
      // The page is known only once the call has run: dispatch resolves it. Every write it makes is counted at the kernel seam
      // (`counted-act.ts`); the call only says what its first write is (a click names its box, an open its address).
      const answer = await announcing(
        actOf(call),
        async () => await this.dispatch(caller, call, seen),
        call.tool === 'browser.open' ? caller.sessionId : undefined,
      );
      return await solveCheck(this.ports.captcha, caller, seen.surface, answer);
    } catch (error) {
      throw await this.withheld(caller, call, (await this.failure(error)) ?? error);
    } finally {
      if (note !== undefined) note.placed(await this.actedPage(caller.sessionId, seen.surface));
    }
  }

  /**
   * The page an agent's act touched, once it is over, for the sign-in lock (today's `actedPage`): its id and context,
   * and every host it was on around the act — where it was when it was resolved, where it is now, and where its popups
   * are now (a popup lives in its opener's cookies and storage, and the act may have opened it). `hosts` is left out
   * when one of them can't be read, so the act counts on every host; nothing when no page was resolved (every page).
   */
  async actedPage(sessionId: string, surface: ResolvedSurface | undefined): Promise<ActedPage | undefined> {
    if (surface?.surface !== 'browser') return undefined;
    const page = {
      id: surface.id,
      ...(surface.incognito === true ? { incognito: true as const } : {}),
      ...(surface.openerId === undefined ? {} : { openerId: surface.openerId }),
    };
    const pages = await this.ports.browser
      .status(sessionId)
      .then(status => status.pages)
      .catch(() => undefined);
    if (pages === undefined) return page;
    const now = pages.filter(each => each.id === surface.id || each.openerId === surface.id).map(each => each.url);
    const urls = surface.url === undefined && surface.opened !== true ? undefined : [surface.url, ...now];
    const hosts = urls?.filter(url => url !== undefined).map(url => hostOf(url));
    if (hosts === undefined || hosts.some(host => host === undefined)) return page;
    return { ...page, hosts: [...new Set(hosts as string[])] };
  }

  /**
   * The checks a FERRET's own act on its whole browser passes (`GET|POST /v1/ferrets/:ferretId/browser`), the same the
   * page tools make: the Browsers switch is on, the browser is the ferret's own (never another ferret's), and the page
   * the act would touch — when it touches one — is the ferret's (opened, handed, or a popup of those) and nobody
   * holds it. A person's call needs none of this: the toolbar is theirs.
   */
  async guardFerretBrowser(ferret: string, target: string, pageId: string | undefined): Promise<void> {
    try {
      if (ferret !== target)
        throw new BrowserToolError('forbidden', 'A ferret acts only on its own browser, not another ferret’s.');
      if (!(await this.ports.policy.allows(ferret, 'browser')))
        throw new BrowserToolError('forbidden', controlRefusal('browser'));
      if (pageId === undefined) return;
      await this.assertAgentMay(ferret, await this.resolve(ferret, pageId));
    } catch (error) {
      throw (await this.failure(error)) ?? error;
    }
  }

  /**
   * The address of the page `name` a FERRET holds, for a plugin that reads it on the ferret's behalf (`BrowsersApi.
   * pageAddressOf`): the Browsers switch is asked live (it refuses, in the agents' sentence, unless a plain yes), then
   * the page is looked up in THIS ferret's own listing and must be the ferret's and held by nobody. Answers the origin
   * only (`scheme://host[:port]`), or `undefined` when there is no such page, it is a person's or is held, or it has no
   * http(s) address. Never a path, query or fragment.
   */
  async pageAddressOf(ferret: string, name: string): Promise<string | undefined> {
    if (!(await this.ports.policy.allows(ferret, 'browser')))
      throw new ApiError(403, agentControlRefusal('browser'), 'forbidden');
    try {
      const rows = (await this.ports.browser.status(ferret)).pages;
      const row = rows.find(candidate => candidate.name === name);
      if (row === undefined) return undefined;
      await this.assertAgentMay(ferret, surfaceOf(row), rows);
      const url = new URL(row.url);
      return (url.protocol === 'http:' || url.protocol === 'https:') && url.host !== ''
        ? `${url.protocol}//${url.host}`
        : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * A ferret's page in a browser that stands on another computer under the owner's yes. Who may open one there is asked before this; what is asked
   * here is what `browser.open` asks: the Browsers switch, and the same record of the write and of who drives.
   */
  async openAt(
    sessionId: string,
    name: string,
    open: (openedBy: SurfaceOpener) => Promise<{ readonly id: string }>,
  ): Promise<void> {
    try {
      if (!(await this.ports.policy.allows(sessionId, 'browser')))
        throw new BrowserToolError('forbidden', controlRefusal('browser'));
      let id = '';
      await writeAct(this.ports.kernel.act, browserTarget(sessionId), 'open', async () => {
        ({ id } = await open({ by: 'agent', sessionId }));
      });
      await this.droveOn({ kind: 'agent', sessionId }, { surface: 'browser', id, name, opened: true });
    } catch (error) {
      throw (await this.failure(error)) ?? error;
    }
  }

  /**
   * Which of a ferret's pages (rows of its own status) are the ferret's — opened by it, handed to it, or popups of those,
   * taken over or not: what it may be SHOWN of its browser. Nothing for a browser that is not its own. Everything else
   * in the session is a person's, and not so much as its id, title or address leaves with an agent's answer.
   */
  async ferretOwnedPages(ferret: string, target: string, rows: PageRows): Promise<ReadonlySet<string>> {
    if (ferret !== target) return new Set();
    const owned = new Set<string>();
    for (const row of rows) if (await this.agentOwns(ferret, surfaceOf(row), rows)) owned.add(row.id);
    return owned;
  }

  /** Every live driving marker, standing takeover and hand-over of a ferret's pages. */
  async controlView(sessionId: string): Promise<SurfaceControlView> {
    try {
      return await this.alive(sessionId, await this.ports.control.view(sessionId, 'browser'));
    } catch (error) {
      throw await this.withheld({ kind: 'person', sessionId }, undefined, (await this.failure(error)) ?? error);
    }
  }

  /**
   * The control record a FERRET may read: its own ferret's, and in it only the pages that are its own (a person's page,
   * its takeover, its hand-over and its asks, stay out). Another ferret's record is refused, not shown empty.
   */
  async ferretControlView(ferret: string, target: string): Promise<SurfaceControlView> {
    try {
      if (ferret !== target)
        throw new BrowserToolError('forbidden', 'A ferret reads only its own browser’s control, not another ferret’s.');
      const view = await this.controlView(target);
      const owned = await this.ferretOwnedPages(ferret, target, (await this.ports.browser.status(target)).pages);
      const mine = <T extends { readonly surface: string; readonly id: string }>(rows: readonly T[]): T[] =>
        rows.filter(row => row.surface !== 'browser' || owned.has(row.id));
      return {
        ...view,
        driving: mine(view.driving),
        takeovers: mine(view.takeovers),
        handed: mine(view.handed),
        opened: mine(view.opened),
        asked: mine(view.asked),
      };
    } catch (error) {
      throw (await this.failure(error)) ?? error;
    }
  }

  /** A person takes a page over from the agent, hands it back, or hands it to the agent. */
  async control(sessionId: string, request: SurfaceControlRequest, by: SurfaceController): Promise<SurfaceControlView> {
    try {
      const surface = await this.resolve(sessionId, request.key);
      if (request.action === 'takeover') {
        await this.ports.control.takeover(sessionId, surface, by);
        this.ports.tabActs?.record(surface.id, { by: 'owner' });
        // Told after it landed, and never failing it: a card that cannot be refused now is refused when it is allowed.
        await this.ports.takeovers
          ?.landed(
            sessionId,
            [surface.name, surface.id].filter((key): key is string => key !== undefined),
          )
          .catch(() => undefined);
      } else if (request.action === 'handback') await this.ports.control.handback(sessionId, surface);
      else await this.ports.control.hand(sessionId, surface, by);
      return await this.controlView(sessionId);
    } catch (error) {
      throw await this.withheld({ kind: 'person', sessionId }, undefined, (await this.failure(error)) ?? error);
    }
  }

  /**
   * A failed call's error as it may leave the daemon (I120; today's `heldOrMasked`), for the ferret's MCP tools and the
   * person's routes alike. A failed read or picture of a page under a hold answers with the hold, success or not: an
   * error can carry the page's words as well as a result can. Every other message passes the same redactor as a read
   * (a worker's error can echo the page's address, a value just typed), and fails CLOSED to a fixed sentence when the
   * redactor cannot run. A refusal keeps its code, so the route still answers its status.
   */
  private async withheld(caller: ToolCaller, call: BrowserToolCall | undefined, error: unknown): Promise<unknown> {
    // A failure on a page that holds a sealed value says nothing of what the browser said (it can echo an element's
    // attributes or the page's words): one fixed sentence, whatever failed. Ferretry's own refusals pass as they are.
    if (caller.kind === 'agent' && !(error instanceof SealedToolError) && (await this.onCoveredPage(caller, call)))
      return error instanceof BrowserToolError
        ? new SealedToolError(sealedWithheld.error)
        : new BrowserToolError('upstream_failed', sealedWithheld.error);
    const key = call !== undefined && HOLD_ANSWERED_TOOLS.has(call.tool) && 'name' in call ? call.name : undefined;
    const page = key === undefined ? undefined : await this.heldPage(caller.sessionId, key);
    const out = await heldOrMasked(
      this.ports.kernel,
      page,
      page === undefined || call === undefined ? undefined : TOOL_OPS[call.tool],
      caller.kind,
      error,
    );
    if (out === error || out instanceof PageHeld) return out;
    if (error instanceof BrowserToolError) return new BrowserToolError(error.code, out.message);
    if (error instanceof ApiError) return new ApiError(error.status, out.message, error.code);
    return out;
  }

  /** Whether the page a call named holds a sealed value now (where the call began, or where the page is now). */
  private async onCoveredPage(caller: ToolCaller, call: BrowserToolCall | undefined): Promise<boolean> {
    const gate = this.ports.sealed;
    if (gate === undefined || !gate.anyLive()) return false;
    if (this.scope.getStore()?.covered === true) return true;
    const key = call !== undefined && 'name' in call ? call.name : undefined;
    if (key === undefined) return false;
    const page = await this.ports.browser
      .status(caller.sessionId)
      .then(status => status.pages.find(each => each.name === key || each.id === key))
      .catch(() => undefined);
    // By the address and by every frame's host, read from the live page.
    return page === undefined
      ? await gate.covered(caller.sessionId, undefined)
      : await this.pageCovered(caller, page.id, page.url);
  }

  /** The page a failed call named, as its hold target and its reference; nothing when it cannot be found. */
  private async heldPage(
    sessionId: string,
    key: string,
  ): Promise<{ readonly id: string; readonly reference: string; readonly signIn?: boolean } | undefined> {
    const found = await this.ports.browser
      .status(sessionId)
      .then(status => status.pages.find(page => page.name === key || page.id === key))
      .catch(() => undefined);
    return found === undefined
      ? undefined
      : {
          id: found.id,
          reference: surfaceReference(found.name ?? found.id),
          ...(this.ports.signInHolds?.has(found.id) === true ? { signIn: true } : {}),
        };
  }

  // ── the page tools' host (`../target/tools`, bound by `./page-host.ts`) ──────────────────────────────────────────

  /**
   * The page `key` names for one of the page tools (`browser_type`, `browser_fill_form`, `browser_request_input`,
   * `browser_ask_owner`), with the checks {@link call} makes before any page tool: the Browsers switch for a ferret,
   * the page looked up inside the caller's own session only, a ferret's own page (opened, handed, or a popup of
   * those), and nobody holding it.
   */
  async pageFor(caller: ToolCaller, key: string): Promise<ResolvedSurface> {
    try {
      if (caller.kind === 'agent' && !(await this.ports.policy.allows(caller.sessionId, 'browser')))
        throw new BrowserToolError('forbidden', controlRefusal('browser'));
      const surface = await this.resolve(caller.sessionId, key);
      if (caller.kind === 'agent') await this.assertAgentMay(caller.sessionId, surface);
      return surface;
    } catch (error) {
      throw (await this.failure(error)) ?? error;
    }
  }

  /**
   * The page a SECURE COPY reads from or pastes into, cleared exactly as `pageFor` clears an agent's page tool (the
   * Browsers switch, the ferret's own page, nobody holding it), with the check the copy repeats INSIDE the page's queue: a
   * takeover that lands while the copy waits its turn still refuses it.
   */
  async copyPageFor(
    sessionId: string,
    key: string,
  ): Promise<{ readonly surface: ResolvedSurface; readonly guard: BrowserActGuard }> {
    const caller: ToolCaller = { kind: 'agent', sessionId };
    const surface = await this.pageFor(caller, key);
    // INSIDE the page's queue the copy repeats every check it was cleared by: the Browsers switch (read afresh), that the page is
    // still the ferret's own (opened, handed, or a popup of those) and that nobody holds it. A switch turned off, a page handed
    // back or a takeover that lands while the copy waits its turn each refuse it before the read.
    return {
      surface,
      guard: async () => {
        if (!(await this.ports.policy.allows(sessionId, 'browser')))
          throw new BrowserToolError('forbidden', controlRefusal('browser'));
        await this.assertAgentMay(sessionId, surface);
      },
    };
  }

  /** Where this ferret's page `key` is now, with none of the checks a tool makes; nothing when it is not found. */
  async addressOf(sessionId: string, key: string): Promise<string | undefined> {
    try {
      return (await this.resolve(sessionId, key)).url;
    } catch {
      return undefined;
    }
  }

  /** Whether a person holds this ferret's page `key` now. A page that is not found is held: nothing is pasted there. */
  async isTakenOver(sessionId: string, key: string): Promise<boolean> {
    try {
      const surface = await this.resolve(sessionId, key);
      return (await this.ports.control.takeoverOf(sessionId, surface)) !== undefined;
    } catch {
      return true;
    }
  }

  /**
   * One page input act (type, fill a form) in the page's own queue, with the takeover check repeated there. The page
   * tools run it INSIDE `kernel.act` on the page's hold target, so nothing here asks a hold again. What it answers is
   * what the browser saw the act do, for who the page signs in only: never shown to the caller.
   */
  async inputOn(
    caller: ToolCaller,
    surface: ResolvedSurface,
    action: Extract<BrowserPageAction, { readonly action: 'type' | 'fill-form' }>,
  ): Promise<{
    readonly passwordField?: true;
    readonly identifierHost?: string;
    readonly identifierFields?: readonly { readonly index: number; readonly host: string }[];
  }> {
    // The real `browser_type` and `browser_fill_form` handlers come here, outside `call`: they get the same per-call scope and the
    // same sealed gate (every selector the action names, asked inside the page's queue) and, on a failure, the same gated sentence.
    const scope: CallScope = { agent: caller.kind === 'agent', ferret: caller.sessionId, covered: false };
    return await this.scope.run(scope, async () => {
      try {
        const answer = await this.ports.browser.actOnPage(
          caller.sessionId,
          surface.id,
          action,
          this.browserGuard(caller, surface, undefined, {
            tool: action.action === 'type' ? 'browser.type' : 'browser.fill_form',
            selectors: selectorsOf(action),
          }),
        );
        if (!('result' in answer)) return {};
        const { passwordField, identifierHost, identifierFields } = answer.result;
        return {
          ...(passwordField === true ? { passwordField: true as const } : {}),
          ...(identifierHost === undefined ? {} : { identifierHost }),
          ...(identifierFields === undefined ? {} : { identifierFields }),
        };
      } catch (error) {
        throw await this.inputFailure(caller, surface, (await this.failure(error)) ?? error);
      }
    });
  }

  /**
   * What a failed page input answers: on a page that holds a sealed value (or one a frame of which does) one fixed sentence,
   * whatever failed, because what the browser says of a failure can echo the page; Ferretry's own refusals pass as they are.
   */
  private async inputFailure(caller: ToolCaller, surface: ResolvedSurface, error: unknown): Promise<unknown> {
    if (caller.kind !== 'agent' || error instanceof SealedToolError) return error;
    const gate = this.ports.sealed;
    if (gate === undefined || !gate.anyLive()) return error;
    const covered =
      this.scope.getStore()?.covered === true || (await this.pageCovered(caller, surface.id, surface.url));
    if (!covered) return error;
    return error instanceof BrowserToolError
      ? new SealedToolError(sealedWithheld.error)
      : new BrowserToolError('upstream_failed', sealedWithheld.error);
  }

  /**
   * Whether a page is one a live copy covers, by its address AND the host of every frame in it, read from the live page. A page
   * whose frames cannot be told counts as covered (it fails closed), a browser that cannot be asked is judged by the address.
   */
  private async pageCovered(caller: ToolCaller, pageId: string, address: string | undefined): Promise<boolean> {
    const gate = this.ports.sealed;
    if (gate === undefined || caller.kind !== 'agent' || !gate.anyLive()) return false;
    const ask = this.ports.browser.pageHosts;
    if (ask === undefined) return await gate.covered(caller.sessionId, address);
    const hosts = await ask.call(this.ports.browser, caller.sessionId, pageId).catch(() => undefined);
    const own = address === undefined ? undefined : hostOfOrigin(address);
    return await gate.covered(caller.sessionId, address, {
      hosts: async () => (hosts === undefined ? undefined : [own, ...hosts]),
    });
  }

  /** Hands a ferret's page to the owner ("Your turn here"); rejects when the owner could not be told. */
  async askOwner(caller: ToolCaller, surface: ResolvedSurface, message: string | undefined): Promise<void> {
    try {
      await this.announce(caller, surface, message ?? true, true);
    } catch (error) {
      throw (await this.failure(error)) ?? error;
    }
  }

  /**
   * Settles when the owner is done with a page handed to them: not asked, not taken over (a takeover ends the ask but the
   * person is still in the page), or the page is gone. Polled, and capped at {@link HAND_BACK_CAP_MS} so it cannot run forever.
   */
  private async handedBack(sessionId: string, surface: ResolvedSurface): Promise<Outcome> {
    const { clock } = this.ports.kernel;
    const ended = await settledWhen({
      open: async () => {
        const view = await this.ports.control.view(sessionId, surface.surface);
        return [...view.asked, ...view.takeovers].some(entry => entry.id === surface.id);
      },
      sleep: async ms => await clock.sleep(ms as Parameters<typeof clock.sleep>[0]),
      pollMs: HAND_BACK_POLL_MS,
      capMs: HAND_BACK_CAP_MS,
    });
    return ended === 'over' ? 'answered' : 'timeout';
  }

  /** The driving marker after a ferret's page input act; a courtesy, so a failure is swallowed. */
  async droveOn(caller: ToolCaller, surface: ResolvedSurface): Promise<void> {
    if (caller.kind !== 'agent') return;
    // The marker is a courtesy to the person watching; a record that cannot take it must not fail an
    // act that already happened.
    await this.ports.control
      .drove(caller.sessionId, surface, caller.name === undefined ? {} : { name: caller.name })
      .catch(() => undefined);
  }

  private async dispatch(
    caller: ToolCaller,
    call: BrowserToolCall,
    seen: { surface?: ResolvedSurface } = {},
  ): Promise<BrowserToolAnswer> {
    const { sessionId } = caller;
    switch (call.tool) {
      case 'browser.list':
        return await this.listPages(caller);
      case 'browser.tabs':
        return await this.tabs(caller, call);
      case 'browser.open': {
        const opener: SurfaceOpener | undefined =
          caller.kind === 'agent' ? { by: 'agent', sessionId } : caller.openedBy;
        let page: Awaited<ReturnType<BrowserToolPorts['browser']['openPage']>> | undefined;
        let openedLifetime: PageLifetime | undefined;
        const held = caller.kind === 'agent' ? await this.ports.recovery?.identityFor(call, sessionId) : undefined;
        if (held?.refused !== undefined) return { summary: held.refused };
        const identity = call.identity ?? held?.identity;
        // Opening is a write on the session's browser; where the new page landed is read back under its own hold.
        await writeAct(this.ports.kernel.act, browserTarget(sessionId), 'open', async () => {
          page = await this.ports.browser.openPage(sessionId, call.name, {
            ...(call.url === undefined ? {} : { url: call.url }),
            ...(opener === undefined ? {} : { openedBy: opener }),
            ...(call.incognito === true ? { incognito: true } : {}),
            // No identity named is the built-in `agent`: never whichever one this session happened to use last.
            identity: identity ?? DEFAULT_BROWSER_IDENTITY,
          });
          openedLifetime = this.ports.browser.pageLifetime?.(page.id);
        });
        if (page === undefined) throw new BrowserToolError('upstream_failed', 'The browser opened no page.');
        const surface: ResolvedSurface = {
          surface: 'browser',
          id: page.id,
          name: call.name,
          ...(page.incognito === true ? { incognito: true } : {}),
          opened: true,
        };
        seen.surface = surface;
        await this.drove(caller, call, surface);
        await this.announce(caller, surface, call.askOwner);
        const kind = call.incognito === true ? 'an incognito page, ' : '';
        const where = identity === undefined || identity === DEFAULT_BROWSER_IDENTITY ? '' : ` in identity ${identity}`;
        const read = await this.readBack(surface, { url: page.url });
        const back = await held?.recover?.(
          sessionId,
          surface.id,
          this.recoveryControl(caller, surface, openedLifetime),
        );
        return {
          summary: `Opened ${kind}${surfaceReference(call.name)}${where}${read?.url === undefined ? '' : ` at ${read.url}`}${handedNote(call.askOwner)}.${page.challenge === undefined ? '' : HUMAN_CHECK_NOTE}${back === undefined ? '' : ` ${back}`}`,
        };
      }
      default: {
        const surface = await this.resolve(sessionId, call.name);
        seen.surface = surface;
        if (caller.kind === 'agent') {
          await this.assertAgentMay(sessionId, surface);
          await this.assertSealedOpen(caller, call.tool, surface, undefined, call);
        }
        const result = await this.onSurface(caller, call, surface);
        await this.drove(caller, call, surface);
        return result;
      }
    }
  }

  private async onSurface(
    caller: ToolCaller,
    call: Exclude<BrowserToolCall, { readonly tool: 'browser.list' | 'browser.tabs' | 'browser.open' }>,
    surface: ResolvedSurface,
  ): Promise<BrowserToolAnswer> {
    const { sessionId } = caller;
    const reference = surfaceReference(surface.name ?? surface.id);
    switch (call.tool) {
      case 'browser.ask_owner':
        if (caller.kind !== 'agent')
          throw new BrowserToolError('bad_request', 'Only an agent hands a surface to its owner; you already have it.');
        await this.announce(caller, surface, call.message ?? true, true);
        return {
          summary: `Asked the owner to take over ${reference}${call.message === undefined ? '' : ' and told them what to do'}. Wait for them: read the surface to see when they are done.`,
        };
      case 'browser.close':
        await writeAct(this.ports.kernel.act, pageTarget(surface.id), 'close', async () => {
          await this.ports.browser.closePage(sessionId, surface.id, this.browserGuard(caller, surface));
        });
        this.ports.control.forget(sessionId, surface);
        return { summary: `Closed ${reference}.` };
      case 'browser.dialog':
      case 'browser.wait_for':
      case 'browser.console':
      case 'browser.network':
      case 'browser.emulate':
        return await this.lifecycle(caller, call, surface, reference);
      case 'browser.upload':
      case 'browser.download':
      case 'browser.pdf':
        return await this.files(caller, call, surface, reference);
      case 'browser.eval':
        return await this.script(caller, call, surface, reference);
      default:
        return await this.browse(caller, call, surface, reference);
    }
  }

  /** `browser.tabs`: the session's pages with their popups, or take on a popup under a name. */
  private async tabs(
    caller: ToolCaller,
    call: Extract<BrowserToolCall, { readonly tool: 'browser.tabs' }>,
  ): Promise<BrowserToolAnswer> {
    if (call.action === 'list') return await this.listPages(caller, true);
    const { sessionId } = caller;
    const surface = await this.resolve(sessionId, call.id ?? '');
    if (caller.kind === 'agent') await this.assertAgentMay(sessionId, surface);
    const reference = surfaceReference(surface.name ?? surface.id);
    if (surface.openerId === undefined)
      throw new BrowserToolError(
        'bad_request',
        `${reference} is not a popup: only a page another page opened can be adopted.`,
      );
    if (surface.name !== undefined) throw new BrowserToolError('conflict', `${reference} already has a name; use it.`);
    const name = call.as ?? '';
    const opener: SurfaceOpener | undefined = caller.kind === 'agent' ? { by: 'agent', sessionId } : caller.openedBy;
    await writeAct(this.ports.kernel.act, pageTarget(surface.id), 'open', async () => {
      await this.ports.browser.adoptPage(sessionId, surface.id, name, opener);
    });
    await this.announce(caller, { ...surface, name, ...(opener === undefined ? {} : { openedBy: opener }) }, undefined);
    return {
      summary: `Adopted the popup ${surface.id} (opened by ${surface.openerId}) as ${surfaceReference(name)}. Use it by that name.`,
    };
  }

  /** The page-lifecycle tools, each as one call to the page's lifecycle port, as one act of its `Op`. */
  private async lifecycle(
    caller: ToolCaller,
    call: LifecycleCall,
    surface: ResolvedSurface,
    reference: string,
  ): Promise<BrowserToolAnswer> {
    const guard = this.browserGuard(caller, surface, call);
    const target = pageTarget(surface.id);
    const send: LifecycleSend = async request =>
      await this.ports.browser.lifecycleOnPage(caller.sessionId, surface.id, request, guard);
    switch (call.tool) {
      case 'browser.dialog': {
        // Answering is a press; what the dialog said and what the page shows next is read back under the page's hold.
        let out: Awaited<ReturnType<LifecycleSend>> | undefined;
        await writeAct(this.ports.kernel.act, target, 'press', async () => {
          out = await send({
            op: 'dialog',
            action: call.action,
            ...(call.promptText === undefined ? {} : { promptText: call.promptText }),
          });
        });
        const read = await this.readBack(surface, {
          ...(out?.reply.text === undefined ? {} : { text: out.reply.text }),
          ...dialogOf(out?.dialog),
        });
        if (read === undefined) return { summary: `Done on ${reference}.` };
        return { summary: `On ${reference}: ${read.text ?? ''}.${dialogNote(out?.dialog, read.dialog)}` };
      }
      case 'browser.wait_for':
        return await this.waitFor(caller, call, surface, reference, target, send);
      case 'browser.console': {
        const { out, read } = await this.readAct(target, 'read', async () => {
          const out = await send({
            op: 'console',
            ...(call.level === undefined ? {} : { level: call.level }),
            ...(call.since === undefined ? {} : { since: call.since }),
            ...(call.limit === undefined ? {} : { limit: call.limit }),
          });
          return { out, reading: { ...textOf(out.reply.text), ...dialogOf(out.dialog) } };
        });
        return {
          summary: `The console of ${reference}.${dialogNote(out.dialog, read.dialog)}`,
          output: clipOutput(read.text ?? ''),
        };
      }
      case 'browser.network': {
        const { out, read } = await this.readAct(target, 'read', async () => {
          const out = await send({
            op: 'network',
            action: call.action,
            ...(call.id === undefined ? {} : { id: call.id }),
            ...(call.filter === undefined ? {} : { filter: call.filter }),
            ...(call.types === undefined ? {} : { types: call.types }),
          });
          return { out, reading: { ...textOf(out.reply.text), ...dialogOf(out.dialog) } };
        });
        const what = call.action === 'get' ? `Request ${call.id ?? ''} of` : 'The requests of';
        return {
          summary: `${what} ${reference}.${dialogNote(out.dialog, read.dialog)}`,
          output: call.action === 'get' ? clipReading(read.text ?? '') : clipOutput(read.text ?? ''),
        };
      }
      case 'browser.emulate': {
        const { tool: _tool, name: _name, ...emulation } = call;
        let out: Awaited<ReturnType<LifecycleSend>> | undefined;
        await writeAct(this.ports.kernel.act, target, 'navigate', async () => {
          out = await send({ op: 'emulate', emulation: emulation as BrowserEmulation });
        });
        const read = await this.readBack(surface, { ...textOf(out?.reply.text), ...dialogOf(out?.dialog) });
        return {
          summary: `${read?.text ?? 'Emulation applied'} on ${reference}.${dialogNote(out?.dialog, read?.dialog)}`,
        };
      }
    }
  }

  /**
   * `browser.wait_for`: ONE SECOND AT A TIME, with the takeover guard between slices, so a wait ends the
   * moment a person takes the page over. A dialog that opens ends it too, since it blocks the page: the result says so.
   * Each slice is one `wait` act, so a hold that begins mid-wait refuses the next slice.
   */
  // read-scoped: none — it answers matched or not, as today; every word of the page it shows (a dialog) comes back through readAct's Redaction.read
  private async waitFor(
    caller: ToolCaller,
    call: Extract<BrowserToolCall, { readonly tool: 'browser.wait_for' }>,
    surface: ResolvedSurface,
    reference: string,
    target: TargetRef,
    send: LifecycleSend,
  ): Promise<BrowserToolAnswer> {
    const condition = waitConditionOf(call);
    const { clock } = this.ports.kernel;
    if (condition.kind === 'time') {
      for (let left = condition.ms; left > 0; left -= BROWSER_WAIT_SLICE_MS) {
        await clock.sleep(Math.min(BROWSER_WAIT_SLICE_MS, left) as Parameters<typeof clock.sleep>[0]);
        if (caller.kind === 'agent') await this.assertFree(caller.sessionId, surface);
      }
      return { summary: `Waited ${String(condition.ms)} ms on ${reference}.`, matched: true };
    }
    const timeoutMs = call.timeoutMs ?? BROWSER_WAIT_DEFAULT_MS;
    const deadline = clock.nowMs() + timeoutMs;
    for (let waited = 0; ; ) {
      const slice = Math.max(1, Math.min(BROWSER_WAIT_SLICE_MS, timeoutMs - waited));
      const { out, read } = await this.readAct(target, 'wait', async () => {
        const out = await send({ op: 'wait', condition, timeoutMs: slice });
        return { out, reading: dialogOf(out.dialog) };
      });
      waited += slice;
      if (out.reply.matched === true)
        return { summary: `The wait on ${reference} is over: it happened.`, matched: true };
      if (out.dialog !== undefined)
        return {
          summary: `The wait on ${reference} stopped: the page is blocked by a dialog.${dialogNote(out.dialog, read.dialog)}`,
          matched: false,
        };
      if (waited >= timeoutMs || clock.nowMs() >= deadline)
        return {
          summary: `Still waiting on ${reference}: the wait timed out after ${String(timeoutMs)} ms.`,
          matched: false,
        };
    }
  }

  private async browse(
    caller: ToolCaller,
    call: Extract<BrowserToolCall, { readonly tool: PageToolName }>,
    surface: ResolvedSurface,
    reference: string,
  ): Promise<BrowserToolAnswer> {
    const lifetime = this.ports.browser.pageLifetime?.(surface.id);
    const op = TOOL_OPS[call.tool];
    const target = pageTarget(surface.id);
    const act = async (): Promise<BrowserActionResult> => {
      try {
        return await this.ports.browser.actOnPage(
          caller.sessionId,
          surface.id,
          pageActionOf(call),
          this.browserGuard(caller, surface, call),
        );
      } catch (error) {
        // An act that failed partway may still have moved the page or typed into it (the browser runtime clears too).
        this.ports.typedIdentities?.cleared(caller.sessionId, surface.id);
        throw error;
      }
    };
    if (op === 'read') {
      // A read is ONE act: what the page says is masked inside it.
      const { out: answer, read } = await this.readAct(target, 'read', async () => {
        const answer = await act();
        return { out: answer, reading: readingOf(answer) };
      });
      this.noted(caller, surface, call, answer, lifetime);
      const at = read.url === undefined ? '' : ` (now at ${read.url})`;
      const check = notesOf(answer, surface.id, read) + (await this.healed(caller, surface, lifetime, read.url));
      if (read.text === undefined || call.tool !== 'browser.read')
        return { summary: `Done on ${reference}${at}.${check}` };
      const mode = browserReadModeOf(call);
      if (call.find !== undefined && read.text === '')
        return { summary: `Nothing in the snapshot of ${reference} contains that text${at}.${check}`, output: '' };
      const output = mode === 'text' ? clipOutput(read.text) : clipReading(read.text);
      const clipped = output.length < read.text.length ? CLIPPED_SNAPSHOT_NOTE : '';
      const refs = mode === 'snapshot' ? REFS_NOTE : '';
      return { summary: `Read ${reference}${at}.${refs}${clipped}${check}`, output };
    }
    if (op === 'picture') {
      // A picture cannot be masked: the act runner refuses it for the whole of a hold (I116). Its words are read back.
      let answer: BrowserActionResult | undefined;
      const picture = acted<'picture'>(
        await this.ports.kernel.act(target, 'picture', async () => {
          answer = await act();
          const page =
            'result' in answer ? (answer.result as { screenshotBase64?: unknown; screenshotFormat?: unknown }) : {};
          const base64 = typeof page.screenshotBase64 === 'string' ? page.screenshotBase64 : '';
          return {
            kind: 'picture' as const,
            mime: page.screenshotFormat === 'jpeg' ? ('image/jpeg' as const) : ('image/png' as const),
            bytes: Buffer.from(base64, 'base64'),
          };
        }),
      );
      if (answer !== undefined) this.noted(caller, surface, call, answer, lifetime);
      const read = answer === undefined ? undefined : await this.readBack(surface, readingOf(answer));
      const at = read?.url === undefined ? '' : ` (now at ${read.url})`;
      const check = answer === undefined || read === undefined ? '' : notesOf(answer, surface.id, read);
      if (picture.bytes.byteLength > 0) return { summary: `A screenshot of ${reference}${at}.${check}`, picture };
      return { summary: `Done on ${reference}${at}.${check}` };
    }
    // A write answers an Ack; where the page is now and what it shows is read back as its own `read` act.
    let answer: BrowserActionResult | undefined;
    await writeAct(this.ports.kernel.act, target, op, async () => {
      answer = await act();
    });
    if (answer === undefined) return { summary: `Done on ${reference}.` };
    this.noted(caller, surface, call, answer, lifetime);
    const read = await this.readBack(surface, readingOf(answer));
    if (read === undefined) return { summary: `Done on ${reference}.` };
    const at = read.url === undefined ? '' : ` (now at ${read.url})`;
    const healed = await this.healed(caller, surface, lifetime, read.url);
    return { summary: `Done on ${reference}${at}.${notesOf(answer, surface.id, read)}${healed}` };
  }

  /** What the machine's own sign-in window hands a recovery (W1-14): the page is the ferret's session's, never its own. */
  machineControl(ferret: string, page: string, lifetime: PageLifetime | undefined): RecoveryControl {
    return this.recoveryControl(
      { kind: 'agent', sessionId: ferret },
      { surface: 'browser', id: page, opened: true },
      lifetime,
    );
  }

  /** What Browsers hands a sign-in recovery to read, press and hand over on one of the ferret's pages. */
  private recoveryControl(
    caller: ToolCaller,
    surface: ResolvedSurface,
    lifetime: PageLifetime | undefined,
  ): RecoveryControl {
    return {
      lifetime,
      guard: (selector, revalidate) =>
        this.browserGuard(
          caller,
          surface,
          selector === undefined
            ? { tool: 'browser.read', name: surface.id }
            : { tool: 'browser.click', name: surface.id, selector },
          undefined,
          revalidate,
        ),
      handOver: async () => {
        await this.askOwner(
          caller,
          surface,
          'Complete the passkey or identity verification on this page, then hand it back.',
        );
        return { handedBack: this.handedBack(caller.sessionId, surface) };
      },
    };
  }

  /**
   * A sign-out that slipped past the blocked addresses (a page script, "sign out everywhere") is spotted here: the ferret's
   * own act left its page on a login wall of a site the graph holds in THIS page's identity. Signed back in by the same
   * recovery `browser_open` runs, on the same standing yes (else the one request, kept by that recovery) and the same
   * turn on the profile. The line to add to the answer, or nothing. A failure never fails the act that already happened.
   */
  private async healed(
    caller: ToolCaller,
    surface: ResolvedSurface,
    lifetime: PageLifetime | undefined,
    url: string | undefined,
  ): Promise<string> {
    if (caller.kind !== 'agent' || url === undefined || lifetime?.live !== true) return '';
    try {
      const held = await this.ports.recovery?.identityFor({ url, identity: identityOfPageId(surface.id) });
      const back = await held?.recover?.(caller.sessionId, surface.id, this.recoveryControl(caller, surface, lifetime));
      return back === undefined ? '' : ` ${back}`;
    } catch {
      return '';
    }
  }

  /** Keeps TypedIdentities for one identifier, a one-email chooser or a sign-in-preserving act; clears it otherwise.
   * Only a live page lifetime can report a landing or restore typed facts. */
  private noted(
    caller: ToolCaller,
    surface: ResolvedSurface,
    call: Extract<BrowserToolCall, { readonly tool: PageToolName }>,
    answer: BrowserActionResult,
    lifetime: PageLifetime | undefined,
  ): void {
    const identities = this.ports.typedIdentities;
    if (identities === undefined || lifetime?.live !== true || !('result' in answer)) return;
    const result = answer.result as Parameters<typeof identityAfter>[1] & { readonly url?: string };
    identities.landed?.(surface.id, result.url, lifetime.id);
    const next = identityAfter(call, result, caller.kind === 'agent');
    if (next === 'keep') identities.seen(caller.sessionId, surface.id, pageHostOf(result.url));
    else if (next === 'clear') identities.cleared(caller.sessionId, surface.id);
    else identities.typed(caller.sessionId, surface.id, next.host, next.username);
  }

  /**
   * An agent's own script, in an isolated world on its page (owner-gated: checked in {@link call}). A script reads
   * AND writes (§4.7 `script`), so it is one act whose text is masked inside it.
   */
  private async script(
    caller: ToolCaller,
    call: Extract<BrowserToolCall, { readonly tool: 'browser.eval' }>,
    surface: ResolvedSurface,
    reference: string,
  ): Promise<BrowserToolAnswer> {
    const element = call.ref !== undefined || call.selector !== undefined ? elementTargetOf(call) : undefined;
    const guard = this.browserGuard(caller, surface, call);
    const scripts = this.ports.scriptedOrigins;
    let ran = false;
    let finished: (() => void) | undefined;
    try {
      const { out: answer, read } = await this.readAct(pageTarget(surface.id), 'script', async () => {
        const answer = await this.ports.browser.scriptOnPage(
          caller.sessionId,
          surface.id,
          {
            source: call.function,
            ...(element === undefined ? {} : { target: element }),
            ...(call.timeoutMs === undefined ? {} : { timeoutMs: call.timeoutMs }),
          },
          async page => {
            // Counted BEFORE the checks: a clipboard capture that begins now waits for this script, and one that began
            // already is seen by the check (sealed/page-guards.ts), so no script can run while a capture reads.
            const ended = this.ports.sealed?.registry.scriptRunning();
            const after = await (async () => {
              try {
                return await guard?.(page);
              } catch (error) {
                ended?.();
                throw error;
              }
            })();
            // The LAST thing before the script runs, inside the page's queue. While it runs, no standing rule fills
            // anywhere, and the host it is about to run on is tainted for the rules at once.
            const before = scripts?.running?.();
            finished = () => {
              before?.();
              ended?.();
            };
            scripts?.scriptedOn(await page.host?.().catch(() => undefined));
            // A script can type or choose an account on any page of the session: who they sign in is no longer known.
            this.ports.typedIdentities?.forget(caller.sessionId);
            ran = true;
            return after;
          },
        );
        // The origin of the world the script ACTUALLY ran in, and where it left the page: each is tainted too.
        scripts?.scriptedOn(hostOf(answer.scriptOrigin));
        scripts?.scriptedOn(hostOf(answer.result.url));
        return {
          out: answer,
          reading: { url: answer.result.url, text: answer.text, ...dialogOf(pendingDialogOf(answer.result)) },
        };
      });
      const output = clipReading(read.text ?? '');
      const clipped = output.length < (read.text ?? '').length ? ' It was clipped to fit: return less.' : '';
      return {
        summary: `Ran your script on ${reference} (now at ${read.url ?? ''}).${clipped}${humanCheckNote(answer, surface.id)}${dialogNote(pendingDialogOf(answer.result), read.dialog)}`,
        output,
      };
    } catch (error) {
      // The script may have run and moved the page, and where it ran or ended can't be read: it may have been any host.
      if (ran) scripts?.scriptedOn(undefined);
      throw error;
    } finally {
      finished?.();
    }
  }

  /**
   * The file tools (S51). An upload hands the page the files the kernel's `work` root confined to the session's
   * folder; a download or a PDF is staged by the browser and SAVED into that folder — never over an existing file
   * unless asked.
   */
  private async files(
    caller: ToolCaller,
    call: Extract<BrowserToolCall, { readonly tool: 'browser.upload' | 'browser.download' | 'browser.pdf' }>,
    surface: ResolvedSurface,
    reference: string,
  ): Promise<BrowserToolAnswer> {
    const { sessionId } = caller;
    const guard = this.browserGuard(caller, surface, call);
    const target = pageTarget(surface.id);
    if (call.tool === 'browser.upload') {
      const prepared = await this.ports.files.prepareUpload(sessionId, call.files);
      let answer: Awaited<ReturnType<BrowserToolPorts['browser']['filesOnPage']>> | undefined;
      await writeAct(this.ports.kernel.act, target, 'fill', async () => {
        answer = await this.ports.browser.filesOnPage(
          sessionId,
          surface.id,
          {
            action: 'upload',
            target: elementTargetOf(call),
            paths: prepared.files.map(file => file.path),
            mode: call.mode ?? 'input',
          },
          guard,
        );
      });
      const started = answer?.result.downloads ?? [];
      const read =
        answer === undefined
          ? undefined
          : await this.readBack(surface, {
              url: answer.result.url,
              ...(started.length === 0 ? {} : { names: started.map(notice => notice.name) }),
            });
      const how = call.mode === 'drop' ? 'Dropped' : 'Gave';
      const at = read?.url === undefined ? '' : ` (now at ${read.url})`;
      const notes =
        answer === undefined || read === undefined
          ? ''
          : `${humanCheckNote(answer, surface.id)}${downloadsNote(started, read.names)}`;
      return {
        summary: `${how} ${plural(prepared.files.length, 'file')} (${sizeWords(prepared.files.reduce((sum, file) => sum + file.size, 0))}) ${call.mode === 'drop' ? 'onto' : 'to'} ${reference}${at}.${notes}`,
      };
    }
    const action: BrowserFileAction =
      call.tool === 'browser.download'
        ? { action: 'download', ...(call.id === undefined ? {} : { downloadId: call.id }) }
        : { action: 'pdf' };
    // A download is a read of the page and a PDF a picture of it (§4.7): the file never leaves the act while held.
    const { out: answer, read } = await this.readAct(
      target,
      call.tool === 'browser.pdf' ? 'picture' : 'read',
      async () => {
        const answer = await this.ports.browser.filesOnPage(sessionId, surface.id, action, guard);
        if (answer.staged === undefined)
          throw new BrowserToolError('upstream_failed', 'The browser staged no file to save.');
        return { out: answer, reading: { names: [answer.staged.name] } };
      },
    );
    const staged = answer.staged;
    if (staged === undefined) throw new BrowserToolError('upstream_failed', 'The browser staged no file to save.');
    const name = read.names?.[0] ?? staged.name;
    const saved = await this.ports.files.save(
      sessionId,
      { ...staged, name },
      { saveAs: call.saveAs, overwrite: call.overwrite === true },
    );
    const what = call.tool === 'browser.pdf' ? 'Printed' : 'Saved';
    return {
      summary: `${what} ${reference} as ${saved.saved} (${sizeWords(saved.size)}) in this session's folder.${humanCheckNote(answer, surface.id)}`,
    };
  }

  /**
   * One act that reads (`read`, `wait`, `script`, `picture`): `work` runs inside the page's queue and returns what it
   * read, which is masked under ONE `Redaction.read` before the act ends. A refused act throws its fixed sentence.
   */
  private async readAct<T>(
    target: TargetRef,
    op: 'read' | 'wait' | 'script' | 'picture',
    work: () => Promise<{ readonly out: T; readonly reading: PageReading }>,
  ): Promise<{ readonly out: T; readonly read: PageReading }> {
    let out: T | undefined;
    let read: PageReading = {};
    const answer = await this.ports.kernel.act(target, op, async () => {
      const done = await work();
      out = done.out;
      read = await this.scrubbed(done.reading);
      if (op === 'picture')
        return { kind: 'picture' as const, mime: 'application/pdf' as const, bytes: new Uint8Array() };
      return { kind: 'content' as const };
    });
    if (!answer.ok) acted(answer);
    if (out === undefined) throw new BrowserToolError('upstream_failed', 'The page act answered nothing.');
    return { out, read };
  }

  /**
   * What a page shows after a write — where it is, what its dialog says, what its downloads are named — as a `read`
   * act of its own, masked. A hold that refuses reads gives nothing back: the caller then says only "Done".
   */
  private async readBack(surface: ResolvedSurface, reading: PageReading): Promise<PageReading | undefined> {
    let read: PageReading | undefined;
    const answer = await this.ports.kernel.act(pageTarget(surface.id), 'read', async () => {
      read = await this.scrubbed(reading);
      return { kind: 'content' as const };
    });
    return answer.ok ? read : undefined;
  }

  /** A page's reading with every vault secret masked, under one vault open (an empty one has nothing to mask) — or refused, never served raw. */
  private async scrubbed(reading: PageReading): Promise<PageReading> {
    if (Object.keys(reading).length === 0) return reading;
    const covered = await this.readingCovered(reading);
    try {
      return await this.ports.kernel.redaction.read(async scrub =>
        covered
          ? {
              // A page that holds a sealed value: where it is is its origin, what it says is not shown.
              ...(reading.url === undefined ? {} : { url: originOnly(scrub.text(reading.url)) }),
              ...(reading.dialog === undefined ? {} : { dialog: sealedWithheld.dialog }),
              ...(reading.names === undefined ? {} : { names: reading.names.map(() => 'a download') }),
            }
          : {
              ...(reading.url === undefined ? {} : { url: scrub.text(reading.url) }),
              ...(reading.text === undefined ? {} : { text: await maskedPageText(scrub, reading.text) }),
              ...(reading.dialog === undefined ? {} : { dialog: scrub.text(reading.dialog) }),
              ...(reading.names === undefined ? {} : { names: reading.names.map(name => scrub.text(name)) }),
            },
      );
    } catch {
      throw new BrowserToolError(
        'unavailable',
        'The page was acted on, but this machine could not open its secret store to mask secrets in what the page shows, so that is withheld. Try again shortly.',
      );
    }
  }

  /** Whether what an agent's act brought back is a page that holds a sealed value: it was when the act began, or it is now. */
  private async readingCovered(reading: PageReading): Promise<boolean> {
    const scope = this.scope.getStore();
    const gate = this.ports.sealed;
    if (gate === undefined || scope === undefined || !scope.agent) return false;
    if (scope.covered) return true;
    if (!gate.anyLive()) return false;
    if (await gate.covered(scope.ferret, reading.url)) {
      scope.covered = true;
      return true;
    }
    return false;
  }

  /**
   * The check the browser runs INSIDE the page's own queue, right before an agent's act: a takeover that landed
   * while the act was waiting its turn still refuses it. Holds and pending input are the act runner's (§4.7).
   */
  private browserGuard(
    caller: ToolCaller,
    surface: ResolvedSurface,
    call?: BrowserToolCall,
    /** What a page tool outside `call` (type, fill) is, for the gate: its tool and every selector it names. */
    facts?: SealedFacts,
    revalidate?: (page: BrowserGuardPage) => Promise<void>,
  ): BrowserActGuard | undefined {
    if (caller.kind !== 'agent') return undefined;
    // Reads also refuse live pairing codes (`./pairing-screen.ts`), with an after-check once the act is over.
    // Takeover is checked last, including when it lands during the sealed or pairing reads.
    const pairing = pairingScreenGuard(call, this.ports.protection);
    return async page => {
      if (call !== undefined) await this.assertSealedOpen(caller, call.tool, surface, page, call);
      else if (facts !== undefined) await this.assertSealedOpen(caller, facts.tool, surface, page, undefined, facts);
      const after = await pairing?.(page);
      await revalidate?.(page);
      await this.assertFree(caller.sessionId, surface);
      return after;
    };
  }

  /**
   * The sealed gate (sealed/gate.ts) for an agent's call on one page: a page that holds a sealed value is closed to a read, script,
   * log, picture and text wait for as long as the copy lives, answers nothing of what it says, and a picture or script of ANY
   * page whose text (frames included) shows a live copy is withheld. Asked before the call (by the address the page had) and
   * again inside the page's queue (by the hosts it IS on now, frames too). The first thing it finds sets the call's `covered`
   * flag, which withholds what the call brings back (a dialog, an address, a title, an error).
   */
  private async assertSealedOpen(
    caller: ToolCaller,
    tool: BrowserToolCall['tool'],
    surface: ResolvedSurface,
    page: BrowserGuardPage | undefined,
    call?: BrowserToolCall,
    facts?: SealedFacts,
  ): Promise<void> {
    const gate = this.ports.sealed;
    if (gate === undefined || caller.kind !== 'agent') return;
    const reference = surfaceReference(surface.name ?? surface.id);
    const scope = this.scope.getStore();
    try {
      if (scope !== undefined && !scope.covered) {
        if (await gate.covered(caller.sessionId, surface.url, page)) scope.covered = true;
      }
      await gate.check({
        ferret: caller.sessionId,
        tool,
        reference,
        address: surface.url,
        page,
        selectors: call === undefined ? (facts?.selectors ?? []) : selectorsOf(call),
        keys: call?.tool === 'browser.press' ? call.keys.map(chord => String(chord)) : [],
        time: call?.tool === 'browser.wait_for' && waitConditionOf(call).kind === 'time',
      });
    } catch (error) {
      if (error instanceof SealedRefusal) throw new SealedToolError(error.message);
      throw error;
    }
  }

  /** The pages, each one an agent may not use left out (today's `listPages` + `listed`). */
  private async listPages(caller: ToolCaller, tabs = false): Promise<BrowserToolAnswer> {
    const status = await this.ports.browser.status(caller.sessionId);
    const rows = await Promise.all(
      status.pages.map(async page => this.listed(caller, { ...surfaceOf(page), title: page.title }, status.pages)),
    );
    // A title and an address are what the page says: masked, for agent and person alike (S16).
    const visible = rows.filter((row): row is AgentSurface => row !== undefined);
    // Which rows a live copy covers, by address AND by every frame's host (a page that merely embeds the site shows it too).
    const covered = new Set<string>();
    if (caller.kind === 'agent')
      await Promise.all(
        visible.map(async row => {
          if (await this.pageCovered(caller, row.id, row.url)) covered.add(row.id);
        }),
      );
    const masked = await this.ports.kernel.redaction.read(scope =>
      visible.map(row => {
        // A page that holds a sealed value is listed by its name and origin only: its title and path are what it says.
        if (covered.has(row.id))
          return {
            ...row,
            title: sealedWithheld.title,
            ...(row.url === undefined ? {} : { url: originOnly(row.url) }),
          };
        return {
          ...row,
          title: scope.text(row.title),
          ...(row.url === undefined ? {} : { url: scope.text(row.url) }),
        };
      }),
    );
    const listing = shown(masked);
    const popups = (listing.surfaces ?? []).filter(row => row.openerId !== undefined && row.name === undefined);
    if (!tabs || popups.length === 0) return listing;
    return {
      ...listing,
      summary: `${listing.summary} Popups with no name yet: ${popups.map(row => row.id).join(', ')}; give one a name with browser.tabs (action "adopt", id, as).`,
    };
  }

  /**
   * One row of a listing — or nothing, for a surface an agent may not use. An agent sees its own
   * surfaces and the ones handed to it, and never so much as the name, title or URL of a person's.
   */
  private async listed(
    caller: ToolCaller,
    row: ResolvedSurface & { readonly title: string; readonly url?: string },
    pages?: PageRows,
  ): Promise<AgentSurface | undefined> {
    const base: AgentSurface = {
      id: row.id,
      ...(row.name === undefined ? {} : { name: row.name }),
      title: row.title,
      ...(row.incognito === true ? { incognito: true } : {}),
      ...(row.identity === undefined ? {} : { identity: row.identity }),
      ...(row.url === undefined ? {} : { url: row.url }),
      ...(row.openerId === undefined ? {} : { openerId: row.openerId }),
    };
    if (caller.kind !== 'agent') return base;
    const available = await this.assertAgentMay(caller.sessionId, row, pages).then(
      () => true,
      () => false,
    );
    return available ? { ...base, available } : undefined;
  }

  /** The page a name or id addresses, looked up in this session's own listing and nowhere else. */
  private async resolve(sessionId: string, key: string): Promise<ResolvedSurface> {
    const found = (await this.ports.browser.status(sessionId)).pages.find(
      candidate => candidate.name === key || candidate.id === key,
    );
    if (found === undefined) {
      const computer = this.ports.browser.stoodOn?.(sessionId, key);
      throw new BrowserToolError(
        'not_found',
        computer === undefined
          ? `There is no ${surfaceReference(key)} in this session. List them with browser.list, or open one with browser.open.`
          : `${surfaceReference(key)} stood on ${computer} and is closed, with its sign-ins there. Open it there again with fy remote open; browser.open would open it on this computer.`,
      );
    }
    return surfaceOf(found);
  }

  /** Whether this surface is the agent's: opened by it, handed to it, or a popup of those. Held or not. */
  private async agentOwns(sessionId: string, surface: ResolvedSurface, pages?: PageRows): Promise<boolean> {
    return (
      openedByAgent(surface.openedBy, sessionId) ||
      (await this.ports.control.isHanded(sessionId, surface)) ||
      (await this.popupOfMine(sessionId, surface, pages))
    );
  }

  /**
   * THE rule for an agent and a page: it is the agent's, and nobody is holding it. Every route and tool that lets an
   * agent reach a page — the page tools, the whole-browser routes, the viewer socket — asks it through here, so a
   * further condition (a sealed value on the page, say) is added in this one place and reaches them all.
   */
  private async assertAgentMay(sessionId: string, surface: ResolvedSurface, pages?: PageRows): Promise<void> {
    const mine = await this.agentOwns(sessionId, surface, pages);
    if (!mine)
      throw new BrowserToolError(
        'forbidden',
        `${surfaceReference(surface.name ?? surface.id)} is a person's, not yours: you may use it only if they hand it to you. Ask them, or open your own.`,
      );
    await this.assertFree(sessionId, surface);
  }

  /**
   * Whether a page is a popup of one of the agent's own: its opener chain — the opener records the
   * daemon keeps, never a claim — ends at a page this agent opened or was handed.
   */
  private async popupOfMine(sessionId: string, surface: ResolvedSurface, known?: PageRows): Promise<boolean> {
    if (surface.openerId === undefined) return false;
    const pages = known ?? (await this.ports.browser.status(sessionId)).pages;
    let openerId: string | undefined = surface.openerId;
    for (let depth = 0; depth < MAX_OPENER_DEPTH && openerId !== undefined; depth += 1) {
      const opener = pages.find(page => page.id === openerId);
      if (opener === undefined) return false;
      const resolved: ResolvedSurface = {
        surface: 'browser',
        id: opener.id,
        ...(opener.name === undefined ? {} : { name: opener.name }),
        ...(opener.openedBy === undefined ? {} : { openedBy: opener.openedBy }),
      };
      if (openedByAgent(opener.openedBy, sessionId) || (await this.ports.control.isHanded(sessionId, resolved)))
        return true;
      openerId = opener.openerId;
    }
    return false;
  }

  /** Whether a person holds THIS page. Holding one tab holds nothing else. */
  private async assertFree(sessionId: string, surface: ResolvedSurface): Promise<void> {
    const takeover = await this.ports.control.takeoverOf(sessionId, surface);
    if (takeover === undefined) return;
    throw new BrowserToolError(
      'taken_over',
      `A person has taken over ${surfaceReference(surface.name ?? surface.id)}; wait or ask them.`,
    );
  }

  private async drove(caller: ToolCaller, call: BrowserToolCall, surface: ResolvedSurface): Promise<void> {
    if (DRIVING_TOOLS.has(call.tool)) await this.droveOn(caller, surface);
  }

  /**
   * Tells the owner's workspace about a surface the AGENT opened (a tab appears) and, when it asked for
   * them, hands it over ("your turn here"). Like the driving marker it is a courtesy to a person
   * watching: a record that cannot take it must not fail an act that already happened — except an
   * explicit ask, whose failure the agent must hear about, since the owner would never be told.
   */
  private async announce(
    caller: ToolCaller,
    surface: ResolvedSurface,
    askOwner: true | string | undefined,
    explicit = false,
  ): Promise<void> {
    if (caller.kind !== 'agent') return;
    const agent = caller.name === undefined ? {} : { name: caller.name };
    const message = typeof askOwner === 'string' ? askOwner : undefined;
    await this.ports.control.opened(caller.sessionId, surface, agent).catch(() => undefined);
    if (askOwner === undefined) return;
    const asking = this.ports.control.asked(caller.sessionId, surface, agent, message);
    if (explicit) await asking;
    else await asking.catch(() => undefined);
  }

  /** What is still alive: a close is not recorded, so a gone page must not keep a tab or an ask. */
  private async alive(sessionId: string, view: SurfaceControlView): Promise<SurfaceControlView> {
    if (view.opened.length === 0 && view.asked.length === 0) return view;
    const live = new Set((await this.ports.browser.status(sessionId)).pages.map(row => row.id));
    return {
      ...view,
      opened: view.opened.filter(entry => live.has(entry.id)),
      asked: view.asked.filter(entry => live.has(entry.id)),
    };
  }
}

const textOf = (text: string | undefined): { readonly text?: string } => (text === undefined ? {} : { text });

/** What an act's answer says that is the PAGE's words: where it is now, what it read, its dialog, its downloads' names. */
function readingOf(answer: BrowserActionResult): PageReading {
  const page: {
    readonly url?: string;
    readonly text?: unknown;
    readonly downloads?: readonly BrowserDownloadNotice[];
  } = 'result' in answer ? answer.result : {};
  const started = page.downloads ?? [];
  return {
    ...(page.url === undefined ? {} : { url: page.url }),
    ...(typeof page.text === 'string' ? { text: page.text } : {}),
    ...dialogOf(pendingDialogOf(page)),
    ...(started.length === 0 ? {} : { names: started.map(notice => notice.name) }),
  };
}

/** The notes after an act: a human check, a dialog, the downloads it started. */
function notesOf(answer: BrowserActionResult, pageId: string, read: PageReading): string {
  const page = 'result' in answer ? answer.result : undefined;
  const started = page?.downloads ?? [];
  return (
    humanCheckNote(answer, pageId) + dialogNote(pendingDialogOf(page), read.dialog) + downloadsNote(started, read.names)
  );
}

/** The one thing a `browser.wait_for` waits for. The call schema already holds it to exactly one. */
// read-scoped: none — it builds the condition from the call and reads nothing
function waitConditionOf(call: Extract<BrowserToolCall, { readonly tool: 'browser.wait_for' }>): BrowserWaitCondition {
  const target = browserTargetOf(call);
  if (target !== undefined && target.kind !== 'point')
    return { kind: 'element', target, state: call.state ?? 'visible' };
  if (call.text !== undefined) return { kind: 'text', text: call.text };
  if (call.textGone !== undefined) return { kind: 'textGone', text: call.textGone };
  if (call.url !== undefined) return { kind: 'url', url: call.url };
  if (call.load !== undefined) return { kind: 'load', state: call.load };
  return { kind: 'time', ms: call.time ?? 1 };
}

const dialogOf = (dialog: BrowserDialogInfo | undefined): { readonly dialog?: string } =>
  dialog === undefined ? {} : { dialog: dialog.message };

/** Told after any act on a page that has a dialog waiting: what it says, and what to do. */
function dialogNote(dialog: BrowserDialogInfo | undefined, scrubbedMessage: string | undefined): string {
  if (dialog === undefined) return '';
  return ` A ${dialog.type} dialog is waiting on this page: "${scrubbedMessage ?? ''}". The page can do nothing until it is answered: use browser.dialog with accept or dismiss (it is dismissed on its own after 30 seconds).`;
}

/** The browser's own action for a page tool's call. */
function pageActionOf(call: Extract<BrowserToolCall, { readonly tool: PageToolName }>): BrowserPageAction {
  const element = elementOfCall(call);
  switch (call.tool) {
    case 'browser.navigate':
      return call.url === undefined ? { action: call.history ?? 'reload' } : { action: 'navigate', url: call.url };
    case 'browser.click':
      return {
        action: 'click',
        ...element,
        ...(call.x === undefined || call.y === undefined ? {} : { x: call.x, y: call.y }),
        ...(call.button === undefined ? {} : { button: call.button }),
        ...(call.double === true ? { double: true } : {}),
        ...(call.modifiers === undefined ? {} : { modifiers: call.modifiers }),
      };
    case 'browser.type':
      return {
        action: 'type',
        ...element,
        text: call.text,
        ...(call.submit === true ? { submit: true } : {}),
        ...(call.slowly === true ? { slowly: true } : {}),
      };
    case 'browser.read':
      return {
        action: 'read',
        ...element,
        mode: browserReadModeOf(call),
        ...(call.find === undefined ? {} : { find: call.find }),
        ...(call.depth === undefined ? {} : { depth: call.depth }),
        ...(call.boxes === true ? { boxes: true } : {}),
      };
    case 'browser.screenshot':
      return {
        action: 'screenshot',
        ...element,
        ...(call.fullPage === true ? { fullPage: true } : {}),
        ...(call.format === undefined ? {} : { format: call.format }),
      };
    case 'browser.hover':
      return { action: 'hover', ...element, ...pointOf(call) };
    case 'browser.drag': {
      const { tool: _tool, name: _name, ...ends } = call;
      return { action: 'drag', ...ends };
    }
    case 'browser.mouse': {
      const { tool: _tool, name: _name, action: mouseAction, ...rest } = call;
      return { action: 'mouse', mouseAction, ...rest };
    }
    case 'browser.press':
      return { action: 'press', keys: call.keys, ...element };
    case 'browser.scroll':
      return {
        action: 'scroll',
        ...element,
        ...(call.text === undefined ? {} : { text: call.text }),
        ...(call.deltaX === undefined ? {} : { deltaX: call.deltaX }),
        ...(call.deltaY === undefined ? {} : { deltaY: call.deltaY }),
        ...(call.pages === undefined ? {} : { pages: call.pages }),
      };
    case 'browser.select':
      return { action: 'select', ...element, values: call.values };
    case 'browser.check':
      return { action: 'check', ...element, checked: call.checked };
    case 'browser.fill_form':
      return { action: 'fill-form', fields: call.fields };
    case 'browser.highlight':
      return { action: 'highlight', ...element, ...(call.clear === true ? { clear: true as const } : {}) };
  }
}

/** The element an upload aims at, as the browser takes it. */
function elementTargetOf(fields: BrowserTargetFields): BrowserElementTarget {
  return fields.ref !== undefined
    ? { kind: 'ref', ref: fields.ref }
    : { kind: 'selector', selector: fields.selector as string };
}

/** What an agent is told when a page has started downloads: each one's name and size, and how to keep it. */
function downloadsNote(downloads: readonly BrowserDownloadNotice[], names: readonly string[] | undefined): string {
  return downloads
    .map((notice, index) => {
      const name = names?.[index] ?? notice.name;
      if (notice.state === 'failed') return ` A download (${name}) failed.`;
      if (notice.state === 'downloading')
        return ` A download started: ${name} is still arriving — save it with browser_download (id ${notice.id}) in a moment.`;
      return ` A download started: ${name}, ${sizeWords(notice.size ?? 0)} — save it with browser_download (id ${notice.id}).`;
    })
    .join('');
}

/** What a page act did to who the page signs in: named someone, changed nothing, or may have changed it unseen. */
type IdentityAfter = 'keep' | 'clear' | { readonly host: string; readonly username: string };

/** The rules {@link BrowserTools} applies, decided from the call and what the browser saw it do. */
function identityAfter(
  call: Extract<BrowserToolCall, { readonly tool: PageToolName }>,
  result: {
    readonly identifierHost?: string | undefined;
    readonly identifierFields?: readonly { readonly index: number; readonly host: string }[] | undefined;
    readonly clickedIdentity?: { readonly host: string; readonly username: string } | undefined;
    readonly passwordField?: true | undefined;
  },
  byAgent: boolean,
): IdentityAfter {
  if (LEAVES_SIGN_IN.has(call.tool)) return 'keep';
  if (!byAgent) return 'clear';
  const password = result.passwordField === true;
  switch (call.tool) {
    case 'browser.type':
      return result.identifierHost === undefined || password
        ? 'clear'
        : { host: result.identifierHost, username: call.text };
    case 'browser.fill_form': {
      const [only, ...more] = result.identifierFields ?? [];
      const entry = only === undefined ? undefined : call.fields[only.index];
      const text = entry?.text ?? entry?.value;
      return password || only === undefined || more.length > 0 || text === undefined
        ? 'clear'
        : { host: only.host, username: text };
    }
    case 'browser.click':
      if (result.clickedIdentity !== undefined) return result.clickedIdentity;
      return call.ref === undefined && call.selector === undefined ? 'clear' : 'keep';
    case 'browser.press':
      return call.keys.every(key => NON_TYPING_KEYS.has(key)) ? 'keep' : 'clear';
    default:
      return 'clear';
  }
}

/** The page acts that cannot change who a page signs in: it is kept through them. */
const LEAVES_SIGN_IN: ReadonlySet<string> = new Set([
  'browser.read',
  'browser.screenshot',
  'browser.hover',
  'browser.scroll',
  'browser.highlight',
  'browser.select',
  'browser.check',
]);

/** A page URL's host, lowercase, or `undefined` when there is none to read. */
function pageHostOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    return new URL(url).host.toLowerCase() || undefined;
  } catch {
    return undefined;
  }
}

/** The element fields of a page tool's call, if it carries any. */
function elementOfCall(call: object): { selector?: string; ref?: string } {
  const { selector, ref } = call as { selector?: unknown; ref?: unknown };
  return {
    ...(typeof selector === 'string' ? { selector } : {}),
    ...(typeof ref === 'string' ? { ref } : {}),
  };
}

function pointOf(call: { readonly x?: number | undefined; readonly y?: number | undefined }) {
  return call.x === undefined || call.y === undefined ? {} : { x: call.x, y: call.y };
}

/** Told after a snapshot: the refs in it are what every act accepts. */
const REFS_NOTE = ' Pass a ref from it (ref: "e12") to any browser tool instead of a selector.';
/** Told when a snapshot was longer than one answer holds. */
const CLIPPED_SNAPSHOT_NOTE =
  ' It was clipped to fit: read one part with a ref or selector, ask for less depth, or find a text.';

const handedNote = (askOwner: true | string | undefined): string =>
  askOwner === undefined ? '' : ' and asked the owner to take over (wait for them)';

function shown(surfaces: readonly AgentSurface[]): BrowserToolAnswer {
  if (surfaces.length === 0) return { summary: 'No browser pages are open for you in this session.', surfaces };
  // A page in an identity other than the built-in one says which, so two identities' pages are never mistaken for each other.
  const names = surfaces
    .map(
      entry =>
        surfaceReference(entry.name ?? entry.id) +
        (entry.identity === undefined || entry.identity === DEFAULT_BROWSER_IDENTITY ? '' : ` (${entry.identity})`),
    )
    .join(', ');
  return { summary: `${plural(surfaces.length, 'browser page')}: ${names}.`, surfaces };
}

/**
 * The subsystems' own refusals, in this domain's words — or nothing, for a genuine defect, which stays itself so it
 * surfaces as the failure it is. A refused act (a hold) answers its fixed sentence (I120).
 */
function translate(error: unknown): BrowserToolError | undefined {
  if (error instanceof BrowserToolError) return error;
  if (error instanceof BrowserTransportError) return fromWorker(error);
  if (error instanceof ApiError && error.status === 409) return new BrowserToolError('conflict', error.message);
  if (!(error instanceof BrowserSessionError)) return undefined;
  if (error.code === 'launch_failed') return new BrowserToolError('unavailable', browserUnavailable(error.message));
  if (error.code === 'not_running')
    return new BrowserToolError(
      'not_found',
      'The browser is not running in this session. Open a page with browser.open.',
    );
  return new BrowserToolError(error.code, error.message);
}

/**
 * The worker's refusal of an act — a ref the page no longer knows, an element that never appeared — in
 * this domain's words, without the transport's "browser action failed:" prefix.
 */
function fromWorker(error: BrowserTransportError): BrowserToolError {
  const message = error.message.replace(/^browser action failed: /u, '');
  switch (error.code) {
    case 'launch_failed':
      return new BrowserToolError('unavailable', browserUnavailable(message));
    case 'not_running':
      return new BrowserToolError(
        'not_found',
        'The browser is not running in this session. Open a page with browser.open.',
      );
    case 'profile_busy':
    case 'login_window_open':
      return new BrowserToolError('conflict', message);
    default:
      return new BrowserToolError(error.code as BrowserToolErrorCode, message);
  }
}

/** One sentence: what is missing, and how to fix it. */
function browserUnavailable(reason: string): string {
  const first = (reason.split('\n')[0] ?? '').trim().slice(0, 200);
  return `Browser tools could not start a browser on this machine (${first || 'no reason given'}): install Google Chrome or set FY_CHROME_BIN to a Chrome binary, then try again.`;
}

/** What an agent is told when its page appears to be asking for a human check: it is one, and the owner solves it. */
function humanCheckNote(answer: BrowserActionResult, pageId: string): string {
  if (!('result' in answer)) return '';
  const page = answer.result.pages.find(candidate => candidate.id === (answer.result.actedPageId ?? pageId));
  return page?.challenge === undefined ? '' : HUMAN_CHECK_NOTE;
}
