import { PageLifetime } from '../../../daemon/pages/lifetime.ts';
import { BrowserSessionService } from '../../../daemon/pages/service.ts';
import { Tabs } from '../../support/tabs.ts';
import { afterEach, describe, it } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixedClock } from '@ferretry/kernel/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import should from 'should';
import { pageTarget } from '../../../daemon/pages/acts.ts';
import { announcing, machineActOf, withCountedActs } from '../../../daemon/tools/counted-act.ts';
import { TabActs } from '../../../daemon/tools/sign-in-doors.ts';
import type { BrowserActGuard } from '../../../daemon/pages/service.ts';
import type { BrowserInputEvent } from '../../../contract/wire/browser.ts';
import type { RecordedSurfaceEvent } from '../../../daemon/tools/types.ts';
import type { DrivenClock } from '@ferretry/kernel/testing';
import { HostTrail, type HostTrailReport } from '../../../daemon/target/sign-in/host-trail.ts';
import { TypedIdentities } from '../../../daemon/target/sign-in/identities.ts';
import { heldViewerHost } from '../../../daemon/stream/held-host.ts';
import { nodeStagedFiles } from '../../../daemon/tools/adapters/staged-files.ts';
import { agentControlPolicy } from '../../../daemon/tools/agent-control.ts';
import { SurfaceControl } from '../../../daemon/tools/control.ts';
import { rootFiles } from '../../../daemon/tools/files.ts';
import { type Actor, type KernelPorts, OP_EFFECTS, type Op } from '@ferretry/kernel/contract';
import {
  ApiError,
  agentControlRefusal,
  type AgentControlKind,
  type AgentControlReader,
  type CallContext,
  type FerretId,
} from '@ferretry/kernel/contract';
import { holdSentence, PageHeld } from '../../../daemon/holds/index.ts';
import { controlRoutes, toolHandler } from '../../../daemon/tools/index.ts';
import type { BrowserToolCall } from '../../../contract/wire/tool-call.ts';
import { BrowserToolError, BrowserTools, type BrowserToolPorts } from '../../../daemon/tools/service.ts';
import { BrowserTransportError } from '../../../daemon/worker/protocol.ts';
import { WORKER_REFUSALS } from '../../../daemon/worker/refusals.ts';
import { callOf } from '../../support/call.ts';
import type { ToolCaller } from '../../../daemon/tools/types.ts';
import { browserKernel } from '../../support/kernel.ts';
import { HIDDEN_FRAGMENT, withAddressRule } from '../../../daemon/address-rule.ts';
import { slicedRedaction, type SlicedCalls } from '../../support/sliced-redaction.ts';
import { workRoots } from '../../support/work-root.ts';
import { actsSince } from '../../support/sign-in-run.ts';

const SECRET = 'hunter2';
const agent: ToolCaller = { kind: 'agent', sessionId: 's1' };
const person: ToolCaller = { kind: 'person', sessionId: 's1', openedBy: { by: 'local' } };

interface FakePage {
  id: string;
  name?: string;
  url: string;
  title: string;
  text: string;
  openedBy?: { by: 'agent'; sessionId: string } | { by: 'local' };
  /** The ferret session whose page this is: a session is shown, and may address, only its own. */
  session?: string;
  /** A popup: the page that opened it. */
  openerId?: string;
}

/**
 * The session's browser, faked at the subsystem seam the tools call: real pages with what they say, every act runs
 * the guard the tools hand it, and every act, upload path and input is recorded.
 */
class FakeBrowser {
  lifetime = new PageLifetime();
  pageLifetime = (_page: string): PageLifetime => this.lifetime;
  readonly pages: FakePage[] = [];
  readonly uploads: (readonly string[])[] = [];
  readonly inputs: BrowserInputEvent[] = [];
  readonly acts: string[] = [];
  /** An act the browser fails, by action: what it throws (a worker's error carries the page's own words). */
  readonly failOn = new Map<string, () => Error>();
  /** Where a page script leaves its page, and the origin of the world it ran in (`undefined`: none read). */
  scriptMoves: string | undefined;
  scriptOrigin: string | undefined;
  /** A script that ran, then failed before it could say where it ended. */
  scriptFails = false;
  /** Called inside the script's turn, after the guard ran and before the script answers. */
  duringScript: (() => void) | undefined;

  /** What the lifecycle tools (wait, dialog, console…) were asked, in order. */
  readonly lifecycles: { readonly op: string; readonly timeoutMs?: number }[] = [];
  /** What each next lifecycle request answers; an empty queue answers "not matched". */
  readonly lifecycleReplies: { reply: { text?: string; matched?: boolean } }[] = [];
  /** Run, in order, right before each lifecycle request's guard: a takeover can land "while it waited". */
  readonly beforeLifecycle: (() => Promise<void>)[] = [];

  /** This session's own pages: a page of another ferret is never listed to it. */
  private ownedBy(sessionId: string): FakePage[] {
    return this.pages.filter(page => (page.session ?? 's1') === sessionId);
  }

  status = async (sessionId: string) => {
    const own = this.ownedBy(sessionId);
    return {
      state: 'running',
      sessionId,
      pages: own.map(page => ({
        id: page.id,
        url: page.url,
        title: page.title,
        ...(page.name === undefined ? {} : { name: page.name }),
        ...(page.openedBy === undefined ? {} : { openedBy: page.openedBy }),
        ...(page.openerId === undefined ? {} : { openerId: page.openerId }),
      })),
      ...(own[0] === undefined ? {} : { activePageId: own[0].id, url: own[0].url, title: '' }),
    } as never;
  };

  private acted(page: FakePage, extra: Record<string, unknown> = {}) {
    return {
      status: {},
      result: {
        url: page.url,
        title: page.title,
        pages: this.pages.map(each => ({ id: each.id, url: each.url, title: each.title })),
        activePageId: page.id,
        actedPageId: page.id,
        ...extra,
      },
    } as never;
  }

  private page(key: string, sessionId = 's1'): FakePage {
    const page = this.ownedBy(sessionId).find(each => each.id === key || each.name === key);
    if (page === undefined) throw new Error(`no page ${key}`);
    return page;
  }

  openPage = async (sessionId: string, name: string, options?: { url?: string; openedBy?: FakePage['openedBy'] }) => {
    const page: FakePage = {
      id: `p${String(this.pages.length + 1)}`,
      name,
      session: sessionId,
      url: options?.url ?? 'about:blank',
      title: 'New',
      text: '',
      ...(options?.openedBy === undefined ? {} : { openedBy: options.openedBy }),
    };
    this.pages.push(page);
    return { id: page.id, url: page.url, title: page.title } as never;
  };

  /** What the live page tells a guard: nothing is on screen that shows a pairing code (`pairing-screen.test.ts` covers one). */
  private guardPage = (extra: object = {}) =>
    ({
      document: async () => ({}),
      pairingState: async () => ({ marked: false, seen: 0, pages: 1, targets: [], totals: { links: {}, lost: 0 } }),
      ...extra,
    }) as never;

  /** The runtime's own order: the guard, the act, then the after-check the guard handed back (even when the act threw). */
  private async guarded<T>(guard: BrowserActGuard | undefined, page: object, work: () => Promise<T>): Promise<T> {
    const after = await guard?.(page as never);
    try {
      return await work();
    } finally {
      await after?.(page as never);
    }
  }

  actOnPage = async (sessionId: string, key: string, action: { action: string }, guard?: BrowserActGuard) =>
    await this.guarded(guard, this.guardPage(), async () => {
      const page = this.page(key, sessionId);
      this.acts.push(action.action);
      const failure = this.failOn.get(action.action);
      if (failure !== undefined) throw failure();
      if (action.action === 'read') return this.acted(page, { text: page.text });
      if (action.action === 'screenshot')
        return this.acted(page, { screenshotBase64: Buffer.from(`pixels ${SECRET}`).toString('base64') });
      return this.acted(page);
    });

  filesOnPage = async (_sessionId: string, key: string, action: { action: string; paths?: readonly string[] }) => {
    const page = this.page(key);
    if (action.paths !== undefined) this.uploads.push(action.paths);
    return { result: { url: page.url, pages: [] } } as never;
  };

  dispatchHumanInput = async (_sessionId: string, input: BrowserInputEvent, _viewer: unknown) => {
    this.inputs.push(input);
  };

  attachViewer = async () => ({ viewerId: 'v1', detach: () => undefined }) as never;
  scriptOnPage = async (sessionId: string, key: string, script: { source: string }, guard?: BrowserActGuard) => {
    const page = this.page(key, sessionId);
    return await this.guarded(guard, this.guardPage({ host: async () => new URL(page.url).host }), async () => {
      this.duringScript?.();
      if (this.scriptFails) throw new Error('Execution context was destroyed');
      if (this.scriptMoves !== undefined) page.url = this.scriptMoves;
      return {
        ...(this.acted(page) as object),
        text: `ran:${script.source}`,
        ...(this.scriptOrigin === undefined ? {} : { scriptOrigin: this.scriptOrigin }),
      } as never;
    });
  };
  closePage = async (sessionId: string, key: string) => {
    const page = this.page(key, sessionId);
    this.pages.splice(this.pages.indexOf(page), 1);
    return undefined as never;
  };
  lifecycleOnPage = async (
    sessionId: string,
    key: string,
    request: { op: string; timeoutMs?: number },
    guard?: BrowserActGuard,
  ) => {
    await this.beforeLifecycle.shift()?.();
    this.page(key, sessionId);
    return await this.guarded(guard, this.guardPage(), async () => {
      this.lifecycles.push({
        op: request.op,
        ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
      });
      return { status: {}, reply: this.lifecycleReplies.shift()?.reply ?? { matched: false } } as never;
    });
  };
  adoptPage = async () => undefined as never;
}

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function harness(
  options: {
    readonly allows?: boolean;
    readonly policy?: (kind: string) => boolean;
    /** The owner's switches as core's AgentControlPort answers them (the real policy); `undefined` is an unbound port. */
    readonly control?: () => AgentControlReader | undefined;
    readonly vault?: FakeVault;
    /** Who each page signs in and where it is (`TypedIdentities`), as the daemon half binds it. */
    readonly typedIdentities?: TypedIdentities;
    /** Accounts' recovery, as the daemon half binds it (a login wall met after an act is healed). */
    readonly recovery?: BrowserToolPorts['recovery'];
    /** The session's browser, when a test restarts the daemon over the same pages. */
    readonly browser?: FakeBrowser;
    readonly runtime?: BrowserToolPorts['browser'];
    /** The surface events an earlier daemon run journaled, replayed the first time a session is asked about. */
    readonly journal?: readonly RecordedSurfaceEvent[];
    /** The clock the tools sleep on (a wait's slices). */
    readonly clock?: DrivenClock;
    /** The list a sign-in run watching the tabs reads: every write the act runner lets through is counted into it. */
    readonly acts?: TabActs;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'ferretry-browser-tools-'));
  roots.push(root);
  const work = join(root, 'work');
  await mkdir(join(work, '.fy'), { recursive: true });
  const browser = options.browser ?? new FakeBrowser();
  const clock = options.clock ?? fixedClock();
  const kernel = browserKernel({ secrets: [SECRET], clock });
  /** Every surface event this run published, as the journal keeps them. */
  const events: RecordedSurfaceEvent[] = [];
  const journal = { reads: 0, unreadable: 0 };
  const control = new SurfaceControl(
    {
      publish: async (_sessionId, type, data) => {
        events.push({ type, data });
      },
      history: async () => {
        journal.reads += 1;
        if (journal.unreadable > 0) {
          journal.unreadable -= 1;
          throw new Error('the journal could not be read');
        }
        return options.journal ?? [];
      },
    },
    { now: () => clock.nowMs() },
  );
  const tools = new BrowserTools({
    browser: options.runtime ?? (browser as unknown as BrowserToolPorts['browser']),
    control,
    kernel:
      options.acts === undefined
        ? kernel.kernel
        : withCountedActs(kernel.kernel as unknown as KernelPorts, options.acts),
    policy:
      options.control === undefined
        ? { allows: async (_ferret, kind) => options.policy?.(kind) ?? options.allows ?? true }
        : agentControlPolicy(options.control),
    files: rootFiles(workRoots(work, join(work, '.fy')), nodeStagedFiles(join(root, 'upload'), clock)),
    binaryName: 'fy',
    ...(options.acts === undefined ? {} : { tabActs: options.acts }),
    ...(options.recovery === undefined ? {} : { recovery: options.recovery }),
    ...(options.typedIdentities === undefined ? {} : { typedIdentities: options.typedIdentities }),
    ...(options.recovery === undefined ? {} : { recovery: options.recovery }),
    // No credential is live in these worlds and no page is the app's (`pairing-screen*.test.ts` is where they are).
    protection: { now: () => clock.nowMs(), appOrigins: () => new Set(), liveSince: () => false },
    // Bound as the daemon half binds them: the Vault's sign-in lock hears scripts and page acts (I98–I100).
    ...(options.vault === undefined
      ? {}
      : {
          scriptedOrigins: {
            running: () => (options.vault as FakeVault).scriptRunning(),
            scriptedOn: (host: string | undefined) => (options.vault as FakeVault).scriptedOn(host),
          },
          pageActs: {
            acted: (sessionId: string, script: boolean) =>
              (options.vault as FakeVault).pageActed(sessionId as FerretId, script),
          },
        }),
  });
  return { root, work, browser, kernel, tools, control, events, journal, clock };
}

/** What a call failed with, whatever it is. */
async function failure(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

/** The person's tools route for ferret `s1` (`POST /v1/ferrets/:ferretId/surfaces/browser/tools`). */
function personRoute(tools: BrowserTools, body: unknown): Promise<unknown> {
  const { call } = callOf({ method: 'POST', path: '/v1/ferrets/s1/surfaces/browser/tools', body, kind: 'host' });
  const withSession = { ...call, params: new Map([['ferretId', 's1']]) } as unknown as CallContext;
  return Promise.resolve(controlRoutes(tools)['POST /v1/ferrets/:ferretId/surfaces/browser/tools'](withSession));
}

async function refusal(work: Promise<unknown>): Promise<BrowserToolError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof BrowserToolError) return error;
    throw error;
  }
  throw new Error('expected the call to be refused');
}

describe('the browser tools — what a page says is masked (S16)', () => {
  it('S16 masks a read and the page address for an agent, and for a person alike', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: `https://example.test/?t=${SECRET}` });
    const page = browser.pages[0] as FakePage;
    page.text = `the password is ${SECRET}`;

    // Act
    const byAgent = await tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' });
    const byPerson = await tools.call(person, { tool: 'browser.read', name: 'app', mode: 'text' });

    // Assert
    for (const read of [byAgent, byPerson]) {
      should(JSON.stringify(read)).not.containEql(SECRET);
      should(read.output).equal('the password is *******');
      should(read.summary).containEql('(now at https://example.test/?t=*******)');
    }
  });

  it('S16 masks the address after a write and in a listing, and never masks a screenshot', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: `https://example.test/${SECRET}` });
    (browser.pages[0] as FakePage).title = `Welcome ${SECRET}`;

    // Act
    const opened = await tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#go' });
    const listed = await tools.call(agent, { tool: 'browser.list' });
    const shot = await tools.call(agent, { tool: 'browser.screenshot', name: 'app' });

    // Assert
    should(opened.summary).equal('Done on %browser:app (now at https://example.test/*******).');
    should(JSON.stringify(listed)).not.containEql(SECRET);
    should(listed.surfaces?.[0]?.title).equal('Welcome *******');
    should(Buffer.from(shot.picture?.bytes ?? new Uint8Array()).toString()).equal(`pixels ${SECRET}`);
  });

  it('S16 answers only "Done" after a write when the page refuses reads, so a held page tells nothing', async () => {
    // Arrange
    const { browser, kernel, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://example.test/account' });
    const target = pageTarget((browser.pages[0] as FakePage).id);
    kernel.hold(target, 'held', ['read', 'picture', 'wait', 'script', 'stream']);

    // Act
    const pressed = await tools.call(agent, { tool: 'browser.press', name: 'app', keys: ['Tab'] });
    const read = await failure(tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' }));

    // Assert
    should(pressed.summary).equal('Done on %browser:app.');
    should(read).be.instanceOf(PageHeld);
    should((read as PageHeld).message).equal(holdSentence('held', '%browser:app', 'agent'));
    should(browser.acts).deepEqual(['press']);
  });
});

describe('the browser tools — an agent open asks the sign-in tree on behalf of its own ferret', () => {
  it('hands the calling ferret and the incognito choice to the recovery, so a secure ferret is never answered', async () => {
    const asked: unknown[] = [];
    const recovery = {
      identityFor: async (call: { incognito?: boolean }, sessionId?: string) => {
        asked.push([sessionId, call.incognito]);
        return undefined;
      },
    } as unknown as NonNullable<BrowserToolPorts['recovery']>;
    const { tools } = await harness({ recovery });
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://example.test/login' });
    await tools.call(agent, { tool: 'browser.open', name: 'two', url: 'https://example.test/', incognito: true });
    should(asked).eql([
      ['s1', undefined],
      ['s1', true],
    ]);
  });
});

describe('the browser tools — a failure leaves masked, and a held page answers with its hold (I120)', () => {
  it('I120 a navigation whose error echoes a secret in the address answers it masked, by tool and by route', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    const url = `https://login.example.test/?token=${SECRET}`;
    browser.failOn.set(
      'navigate',
      () =>
        new BrowserTransportError(
          'upstream_failed',
          `browser action failed: page.goto: net::ERR_NAME_NOT_RESOLVED at ${url}`,
          502,
        ),
    );
    const { call } = callOf({ method: 'POST', path: '/v1/tools/browser_navigate', kind: 'agent' });

    // Act
    const byFerret = await toolHandler(tools, 'browser_navigate')(call, { name: 'app', url });
    const byPerson = (await failure(personRoute(tools, { tool: 'browser.navigate', name: 'app', url }))) as ApiError;

    // Assert
    should(byFerret).deepEqual({
      text: 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://login.example.test/?token=*******',
      isError: true,
    });
    should(byPerson).be.instanceOf(ApiError);
    should(byPerson.status).equal(502);
    should(byPerson.message).equal(
      'page.goto: net::ERR_NAME_NOT_RESOLVED at https://login.example.test/?token=*******',
    );
  });

  it('a read the worker refused for a reason of its own says that reason, to a ferret and to a person', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    const sentence = WORKER_REFUSALS['frame-unread'];
    browser.failOn.set(
      'read',
      () => new BrowserTransportError('upstream_failed', `browser action failed: ${sentence}`, 502, 'frame-unread'),
    );
    const { call } = callOf({ method: 'POST', path: '/v1/tools/browser_read', kind: 'agent' });

    // Act
    const byFerret = await toolHandler(tools, 'browser_read')(call, { name: 'app', mode: 'text' });
    const byPerson = (await failure(
      personRoute(tools, { tool: 'browser.read', name: 'app', mode: 'text' }),
    )) as ApiError;

    // Assert
    should(byFerret).deepEqual({ text: sentence, isError: true });
    should(byPerson.message).equal(sentence);
  });

  it('I120 a read that fails on a page a hold began on answers with the hold, never the page’s error', async () => {
    // Arrange
    const { browser, kernel, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    const target = pageTarget((browser.pages[0] as FakePage).id);
    // The owner's value lands while the read is in the page, and the page's error then carries what it shows.
    browser.failOn.set('read', () => {
      kernel.hold(target, 'held', ['read', 'picture', 'wait', 'script', 'stream']);
      return new BrowserTransportError(
        'upstream_failed',
        'browser action failed: the field now says Welcome back, ana',
        502,
      );
    });
    const { call } = callOf({ method: 'POST', path: '/v1/tools/browser_read', kind: 'agent' });

    // Act
    const byFerret = await toolHandler(tools, 'browser_read')(call, { name: 'app', mode: 'text' });
    const byPerson = (await failure(
      personRoute(tools, { tool: 'browser.read', name: 'app', mode: 'text' }),
    )) as ApiError;

    // Assert
    should(byFerret).deepEqual({ text: holdSentence('held', '%browser:app', 'agent'), isError: true });
    should(byPerson).be.instanceOf(ApiError);
    should(byPerson.status).equal(409);
    should(byPerson.message).equal(holdSentence('held', '%browser:app', 'person'));
    should(JSON.stringify([byFerret, byPerson.message])).not.containEql('ana');
  });
});

describe('the browser tools — a sign-out met after an act is healed at the login wall', () => {
  /** Accounts' recovery, as a stub: what it was asked, and what it says for a page it signs back in. */
  const healer = (answer: 'held' | 'none' | 'throws') => {
    let failing = false;
    const asked: unknown[] = [];
    const recovered: string[] = [];
    const recovery = {
      identityFor: async (call: unknown) => {
        asked.push(call);
        if (answer === 'none') return undefined;
        return {
          identity: 'agent',
          recover: async (session: string, page: string) => {
            recovered.push(`${session}:${page}`);
            if (failing) throw new Error('the page went away');
            return 'example.test had logged out; it is signed back in (identity agent).';
          },
        };
      },
    } as unknown as BrowserToolPorts['recovery'];
    return {
      recovery,
      asked,
      recovered,
      fail: () => {
        failing = answer === 'throws';
      },
    };
  };
  const opened = async (options: Parameters<typeof harness>[0]) => {
    const world = await harness(options);
    await world.tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://example.test/home' });
    return world;
  };

  it('should sign the ferret’s page back in after a click lands it on a held login, and say so in the answer', async () => {
    const { recovery, asked, recovered } = healer('held');
    const { browser, tools } = await opened({ recovery });
    asked.length = 0;
    recovered.length = 0;
    (browser.pages[0] as FakePage).url = 'https://example.test/login';

    const answer = await tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#go' });

    should(asked).eql([{ url: 'https://example.test/login', identity: 'agent' }]);
    should(recovered).eql(['s1:p1']);
    should(answer.summary).containEql('(now at https://example.test/login)');
    should(answer.summary).containEql('is signed back in');
  });

  it('should heal after a read of a page that was signed out by its own script too', async () => {
    const { recovery, recovered } = healer('held');
    const { tools } = await opened({ recovery });
    recovered.length = 0;

    const answer = await tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' });

    should(recovered).eql(['s1:p1']);
    should(answer.summary).containEql('is signed back in');
  });

  it('should add nothing when no held site is on the page, and never heal for a person', async () => {
    const none = healer('none');
    const held = healer('held');
    const first = await opened({ recovery: none.recovery });
    const second = await opened({ recovery: held.recovery });
    held.recovered.length = 0;

    const answer = await first.tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#go' });
    await second.tools.call(person, { tool: 'browser.click', name: 'app', selector: '#go' });

    should(answer.summary).equal('Done on %browser:app (now at https://example.test/home).');
    should(held.recovered).eql([]);
  });

  it('should still answer the act that already happened when the recovery fails', async () => {
    const { recovery, fail } = healer('throws');
    const { tools } = await opened({ recovery });
    fail();

    const answer = await tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#go' });

    should(answer.summary).equal('Done on %browser:app (now at https://example.test/home).');
  });
});

describe('the browser tools — files a page is handed (S51)', () => {
  it('S51 hands the page the daemon’s own copy of a file in the ferret’s folder, never its path', async () => {
    // Arrange
    const { browser, work, tools } = await harness();
    await writeFile(join(work, 'hello.txt'), 'hello');
    await tools.call(agent, { tool: 'browser.open', name: 'up' });

    // Act
    const given = await tools.call(agent, { tool: 'browser.upload', name: 'up', selector: '#f', files: ['hello.txt'] });

    // Assert
    const [path] = browser.uploads[0] ?? [];
    should(given.summary).startWith('Gave 1 file (5 B) to %browser:up');
    should(path).not.equal(join(work, 'hello.txt'));
    should(path?.startsWith(work)).be.false();
    should(await readFile(path ?? '', 'utf8')).equal('hello');
  });

  it('S51 refuses a path outside the folder, a link that leaves it, and the daemon’s state home', async () => {
    // Arrange
    const { root, browser, work, tools } = await harness();
    await writeFile(join(root, 'outside.txt'), 'secret');
    await symlink(join(root, 'outside.txt'), join(work, 'escape.txt'));
    await writeFile(join(work, '.fy', 'api-token'), 'fy_admin_token');
    await symlink(join(work, '.fy', 'api-token'), join(work, 'token.txt'));
    await tools.call(agent, { tool: 'browser.open', name: 'up' });
    const upload = (files: string[]) =>
      refusal(tools.call(agent, { tool: 'browser.upload', name: 'up', selector: '#f', files }));

    // Act
    const parent = await upload(['../outside.txt']);
    const link = await upload(['escape.txt']);
    const home = await upload(['.fy/api-token']);
    const token = await upload(['token.txt']);

    // Assert
    for (const refused of [parent, link, home, token]) should(refused.code).equal('forbidden');
    should(token.message).containEql('state home');
    should(browser.uploads).have.length(0);
  });

  it('S51 refuses every file tool to a ferret while "What agents may control" keeps Files off', async () => {
    // Arrange
    const { work, tools } = await harness({ allows: false });
    await writeFile(join(work, 'hello.txt'), 'hello');

    // Act
    const refused = await refusal(
      tools.call(agent, { tool: 'browser.upload', name: 'up', selector: '#f', files: ['hello.txt'] }),
    );

    // Assert
    should(refused.code).equal('forbidden');
    should(refused.message).containEql('What agents may control');
  });
});

describe('the viewer stream’s input, through the act runner (R549)', () => {
  it('R549 dispatches one inserted text as ONE input event on the viewed page, never split', async () => {
    // Arrange
    const { browser, kernel, tools } = await harness();
    await tools.call(person, { tool: 'browser.open', name: 'app' });
    const host = heldViewerHost(kernel.kernel, browser as never, { caller: 'admin', mayType: true });
    const text = 'a whole sentence, typed at once';

    // Act
    await host.dispatchHumanInput('s1', { kind: 'insertText', text }, 'v1');

    // Assert
    should(browser.inputs).deepEqual([{ kind: 'insertText', text }]);
  });

  it('R549 never refuses the owner’s own viewer input on a page under an input hold, while the agent’s type there is refused', async () => {
    // Arrange — an input hold that refuses every type and press on the page (the owner just typed a private value).
    const { browser, kernel, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    kernel.hold(pageTarget((browser.pages[0] as FakePage).id), 'held', ['type', 'press']);
    const host = heldViewerHost(kernel.kernel, browser as never, { caller: 'admin', mayType: true });

    // Act
    const byAgent = await failure(tools.call(agent, { tool: 'browser.type', name: 'app', selector: '#q', text: 'x' }));
    await host.dispatchHumanInput('s1', { kind: 'insertText', text: 'owner types' }, 'v1');
    await host.dispatchHumanInput('s1', { kind: 'key', type: 'keyDown', key: 'Enter', code: 'Enter' }, 'v1');
    await host.dispatchHumanInput('s1', { kind: 'mouse', type: 'mousePressed', x: 1, y: 2, button: 'left' }, 'v1');

    // Assert — the agent's act never reached the page; every one of the owner's inputs did.
    should((byAgent as Error).message).equal(
      'This is held right now because the owner just typed a private value into it.',
    );
    should(browser.acts).deepEqual([]);
    should(browser.inputs.map(input => input.kind)).deepEqual(['insertText', 'key', 'mouse']);
  });
});

describe('the browser tools — what a ferret did to a page, told to the Vault’s sign-in lock (I98)', () => {
  it('I98 a page script is one script act on its page, and tells the Vault it runs, where it ran and where it left the page', async () => {
    // Arrange
    const vault = new FakeVault();
    const { browser, kernel, tools } = await harness({ vault });
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://accounts.example.test/login' });
    browser.scriptOrigin = 'https://frame.example.test';
    browser.scriptMoves = 'https://elsewhere.example.org/';
    let runningDuring = -1;
    browser.duringScript = () => {
      runningDuring = vault.scriptsRunning;
    };

    // Act
    await tools.call(agent, { tool: 'browser.eval', name: 'app', function: '() => document.title' });

    // Assert — one `script` act on the page's hold target, the machine-wide "running" closed only after it,
    // every host the script could have touched tainted, and the act filed as a script on that page.
    should(kernel.acts.filter(act => act.op === 'script').map(act => act.target)).deepEqual([
      { kind: 'page', key: 'p1' },
    ]);
    should(runningDuring).equal(1);
    should(vault.scriptsRunning).equal(0);
    should(vault.scriptedHosts).deepEqual(['accounts.example.test', 'frame.example.test', 'elsewhere.example.org']);
    should(vault.pageActs.map(act => [act.ferret, act.script, act.placed?.id])).deepEqual([
      ['s1', false, 'p1'],
      ['s1', true, 'p1'],
    ]);
  });

  it('I98 a script that ran but could not say where it ended taints every host, and its act is still placed', async () => {
    // Arrange
    const vault = new FakeVault();
    const { browser, tools } = await harness({ vault });
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://accounts.example.test/login' });
    browser.scriptFails = true;

    // Act
    const failed = await failure(tools.call(agent, { tool: 'browser.eval', name: 'app', function: '() => 1' }));

    // Assert — the host it was on, then `undefined` (any host: the lock reads it as scripted everywhere).
    should(failed).be.instanceOf(Error);
    should(vault.scriptedHosts).deepEqual(['accounts.example.test', undefined]);
    should(vault.scriptsRunning).equal(0);
    should(vault.pageActs.at(-1)).match({ ferret: 's1', script: true });
    should(vault.pageActs.at(-1)?.placed?.id).equal('p1');
  });

  it('I98 a script refused by the owner’s Page scripts switch runs nothing and tells the Vault nothing', async () => {
    // Arrange — the daemon half's policy today: Browsers on, Page scripts off (fails closed).
    const vault = new FakeVault();
    const { tools: refusing } = await harness({ vault, policy: kind => kind === 'browser' });
    await refusing.call(agent, { tool: 'browser.open', name: 'app', url: 'https://accounts.example.test/' });
    const told = vault.pageActs.length;

    // Act
    const refused = await refusal(refusing.call(agent, { tool: 'browser.eval', name: 'app', function: '() => 1' }));

    // Assert
    should(refused.code).equal('forbidden');
    should(vault.pageActs.length).equal(told);
    should(vault.scriptedHosts).deepEqual([]);
  });

  it('I100 a read tells the Vault nothing; a click is told, and placed on its page with the hosts around it', async () => {
    // Arrange
    const vault = new FakeVault();
    const { tools } = await harness({ vault });
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://accounts.example.test/login' });
    const told = vault.pageActs.length;

    // Act
    await tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' });
    await tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#next' });
    await tools.call(person, { tool: 'browser.click', name: 'app', selector: '#next' });

    // Assert — only the ferret's click; a person's act is not the ferret's steering.
    const acts = vault.pageActs.slice(told);
    should(acts).have.length(1);
    should(acts[0]?.placed).deepEqual({ id: 'p1', hosts: ['accounts.example.test'] });
  });

  it('should drop an old browser result whose redaction finishes after worker exit and page-id reuse', async () => {
    const told: HostTrailReport[] = [];
    const identities = new TypedIdentities(
      () => 0,
      new HostTrail(
        report => told.push(report),
        () => '2026-11-27T09:00:00.000Z',
      ),
    );
    const launched: Tabs[] = [];
    const runtime = new BrowserSessionService(
      { get: async () => ({}) },
      {
        launch: async () => {
          const tabs = new Tabs();
          launched.push(tabs);
          return tabs.automation;
        },
      },
      () => 0,
      undefined,
      undefined,
      { closed: (_session, page, lifetime) => identities.closed(page, lifetime) },
    );
    const { tools, kernel } = await harness({ typedIdentities: identities, runtime });
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://old.test/login' });
    let entered!: () => void;
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => {
      entered = resolve;
    });
    const resumed = new Promise<void>(resolve => {
      finish = resolve;
    });
    const read = kernel.kernel.redaction.read;
    kernel.kernel.redaction.read = async work => {
      entered();
      await resumed;
      return await read(work);
    };
    const stale = tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' });
    await waiting;
    // The page's queue has answered. Vault redaction is still awaiting, outside that queue.
    const original = (await runtime.status('s1')).pages.find(page => page.name === 'app');
    if (original === undefined || launched[0] === undefined) throw new Error('expected an open page');
    launched[0].die();
    await runtime.status('s1');
    const replacement = await runtime.openPage('s1', 'app', {
      url: 'https://replacement.test/login',
      openedBy: { by: 'agent', sessionId: 's1' },
    });
    should(replacement.id).equal(original.id);
    const afterClose = told.length;
    finish();
    await stale;
    should(told.slice(afterClose)).eql([]);
    await tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' });
    const landing = told.at(-1);
    should(landing && 'trail' in landing ? landing.trail : undefined).eql(['replacement.test']);
    should(landing && 'moved' in landing ? landing.moved : undefined).equal(false);
  });

  it('should discard redaction delayed past a Chrome-originated close without a status refresh', async () => {
    const told: HostTrailReport[] = [];
    const identities = new TypedIdentities(
      () => 0,
      new HostTrail(
        report => told.push(report),
        () => '2026-11-27T09:00:00.000Z',
      ),
    );
    const tabs = new Tabs();
    const runtime = new BrowserSessionService(
      { get: async () => ({}) },
      { launch: async () => tabs.automation },
      () => 0,
      undefined,
      undefined,
      { closed: (_session, page, lifetime) => identities.closed(page, lifetime) },
    );
    const { tools, kernel } = await harness({ typedIdentities: identities, runtime });
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://old.test/login' });
    const original = (await runtime.status('s1')).pages.find(page => page.name === 'app');
    if (original === undefined) throw new Error('expected an open page');
    const lifetime = runtime.pageLifetime(original.id);
    let entered!: () => void;
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => {
      entered = resolve;
    });
    const resumed = new Promise<void>(resolve => {
      finish = resolve;
    });
    const read = kernel.kernel.redaction.read;
    kernel.kernel.redaction.read = async work => {
      entered();
      await resumed;
      return await read(work);
    };
    const stale = tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' });
    await waiting;
    // No daemon status/read/open between Chrome's close and the stale result finishing.
    tabs.chromeClose(original.id);
    const afterClose = told.length;
    finish();
    await stale;
    should(told.slice(afterClose)).eql([]);
    should(lifetime?.live).equal(false);
    should(told.at(-1)).match({ closed: true, page: original.id, lifetime: lifetime?.id });
  });

  it('W-124 U6 every act the agent tools answer tells the host trail where the page is, by its own page id and host only', async () => {
    // Arrange
    const told: HostTrailReport[] = [];
    const identities = new TypedIdentities(
      () => 0,
      new HostTrail(
        report => told.push(report),
        () => '2026-11-27T09:00:00.000Z',
      ),
    );
    const { tools } = await harness({ typedIdentities: identities });
    await tools.call(agent, {
      tool: 'browser.open',
      name: 'app',
      url: 'https://accounts.example.test/login?token=SECRET-TOKEN',
    });

    // Act
    await tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#next' });

    // Assert — the page id's identity, the host, and nothing of the address after it.
    should(told.length).be.aboveOrEqual(1);
    should(
      told.every(report => report.identity === 'agent' && 'host' in report && report.host === 'accounts.example.test'),
    ).equal(true);
    should(JSON.stringify(told)).not.containEql('SECRET-TOKEN');
  });
});

/** The owner's switches as Ferrets' reader answers them: only `on` kinds are allowed; every ask is recorded. */
function switches(...on: readonly AgentControlKind[]) {
  const asked: Array<[string, AgentControlKind]> = [];
  const reader: AgentControlReader = {
    allows: async (ferret, kind) => {
      asked.push([ferret, kind]);
      return on.includes(kind);
    },
  };
  return { asked, reader };
}

// Today's refusal: rebuild-ref packages/daemon/src/lib/agent-tools/service.ts:436-437 throws
// `AgentToolError('forbidden', controlRefusal(kind))`, the sentence at policy.ts:96-101.
const BROWSERS_OFF =
  'This machine does not let agents control browsers: "What agents may control › Browsers" is off in this machine\'s settings. Ask the person to turn it on if you need it.';
const FILES_OFF =
  'This machine does not let agents control files: "What agents may control › Files" is off in this machine\'s settings. Ask the person to turn it on if you need it.';
// Today's `pageScriptsRefusal('fy')`: rebuild-ref packages/daemon/src/lib/agent-tools/policy.ts:108-110.
const PAGE_SCRIPTS_OFF =
  'browser.eval is off on this machine: "What agents may control › Page scripts" is off, and only the owner can turn it on — in the app (Settings › this machine › What agents may control › Page scripts), with `fy machine set agent-control scripts on`, or with agentControl.pageScripts: true in machine.yaml. Turning it on waits for their confirmation, because a page script can read what a page holds, sign-ins on the shared profile included. Ask them if you need it; the other browser tools work without it.';

describe('the browser tools follow core’s AgentControlPort (What agents may control)', () => {
  it('AC1 refuses a ferret every page tool, with today’s code and sentence, while Browsers is off', async () => {
    // Arrange
    const { reader, asked } = switches('files', 'scripts');
    const { tools } = await harness({ control: () => reader });

    // Act
    const refused = await refusal(tools.call(agent, { tool: 'browser.open', name: 'app' }));
    const typing = await refusal(tools.pageFor(agent, 'app'));

    // Assert
    should(refused.code).equal('forbidden');
    should(refused.message).equal(BROWSERS_OFF);
    should(refused.message).equal(agentControlRefusal('browser'));
    should(typing.code).equal('forbidden');
    should(typing.message).equal(BROWSERS_OFF);
    should(asked[0]).deepEqual(['s1', 'browser']);
  });

  it('AC2 allows the same call while Browsers is on', async () => {
    // Arrange
    const { reader } = switches('browser');
    const { tools } = await harness({ control: () => reader });

    // Act
    const opened = await tools.call(agent, { tool: 'browser.open', name: 'app' });

    // Assert
    should(opened.summary).be.a.String();
  });

  it('AC3 refuses a ferret when the port is unbound (fails closed)', async () => {
    // Arrange
    const { tools } = await harness({ control: () => undefined });

    // Act
    const refused = await refusal(tools.call(agent, { tool: 'browser.open', name: 'app' }));
    const script = await refusal(tools.call(person, { tool: 'browser.eval', name: 'app', function: '() => 1' }));

    // Assert
    should(refused.code).equal('forbidden');
    should(refused.message).equal(BROWSERS_OFF);
    should(script.code).equal('forbidden');
  });

  it('AC3 refuses with today’s code and sentence when looking the port up throws (a plugin still building)', async () => {
    // Arrange — the kernel's `uses.current()` throws a TypeError until the plugin is built
    const { tools } = await harness({
      control: () => {
        throw new TypeError('uses.current() before build');
      },
    });

    // Act
    const refused = await refusal(tools.call(agent, { tool: 'browser.open', name: 'app' }));

    // Assert
    should(refused.code).equal('forbidden');
    should(refused.message).equal(BROWSERS_OFF);
  });

  it('AC3 refuses when the reader throws or answers anything but a plain yes', async () => {
    // Arrange
    const throwing = await harness({
      control: () => ({
        allows: async () => {
          throw new Error('limits.yaml unreadable');
        },
      }),
    });
    const undetermined = await harness({ control: () => ({ allows: async () => undefined as never }) });

    // Act
    const thrown = await refusal(throwing.tools.call(agent, { tool: 'browser.open', name: 'app' }));
    const unknown = await refusal(undetermined.tools.call(agent, { tool: 'browser.open', name: 'app' }));

    // Assert
    should(thrown.message).equal(BROWSERS_OFF);
    should(unknown.message).equal(BROWSERS_OFF);
  });

  it('AC6 listing what is open follows Browsers too: refused while it is off, allowed once it is on', async () => {
    // Arrange — today's `switchOf` maps every `browser.*` tool, `browser.list` included, to the Browsers switch
    // (rebuild-ref packages/daemon/src/lib/agent-tools/service.ts:334-343): a page's title and address stay hidden.
    let on: readonly AgentControlKind[] = ['browser'];
    const { browser, tools } = await harness({
      control: () => ({ allows: async (_ferret, kind) => on.includes(kind) }),
    });
    await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://example.test/inbox' });
    (browser.pages[0] as FakePage).title = 'Inbox';

    // Act — the owner turns Browsers off, then on again
    on = ['files', 'scripts'];
    const refused = await refusal(tools.call(agent, { tool: 'browser.list' }));
    on = ['browser'];
    const listed = await tools.call(agent, { tool: 'browser.list' });

    // Assert
    should(refused.code).equal('forbidden');
    should(refused.message).equal(BROWSERS_OFF);
    should(JSON.stringify(refused)).not.containEql('Inbox');
    should(listed.surfaces?.[0]?.title).equal('Inbox');
  });

  it('AC4 file transfer follows Files alone, and page scripts follow Page scripts alone', async () => {
    // Arrange — Browsers on, Files off, Page scripts off
    const base = switches('browser');
    const { tools, work } = await harness({ control: () => base.reader });
    await writeFile(join(work, 'hello.txt'), 'hello');
    await tools.call(agent, { tool: 'browser.open', name: 'up' });

    // Act
    const upload = await refusal(
      tools.call(agent, { tool: 'browser.upload', name: 'up', selector: '#f', files: ['hello.txt'] }),
    );
    const script = await refusal(tools.call(agent, { tool: 'browser.eval', name: 'up', function: '() => 1' }));
    const read = await tools.call(agent, { tool: 'browser.read', name: 'up', mode: 'text' });

    // Assert — each refused for its OWN switch; the page tool is untouched
    should(upload.message).equal(FILES_OFF);
    should(script.message).equal(PAGE_SCRIPTS_OFF);
    should(script.message).not.equal(upload.message);
    should(read.summary).be.a.String();
  });

  it('AC4 turning Files on lets uploads through while scripts stay off; turning Page scripts on lets eval through', async () => {
    // Arrange
    const filesOn = await harness({ control: () => switches('browser', 'files').reader });
    await writeFile(join(filesOn.work, 'hello.txt'), 'hello');
    await filesOn.tools.call(agent, { tool: 'browser.open', name: 'up' });
    const scriptsOn = await harness({ control: () => switches('browser', 'scripts').reader });
    await scriptsOn.tools.call(agent, { tool: 'browser.open', name: 'up' });

    // Act
    await filesOn.tools.call(agent, { tool: 'browser.upload', name: 'up', selector: '#f', files: ['hello.txt'] });
    const stillOff = await refusal(
      filesOn.tools.call(agent, { tool: 'browser.eval', name: 'up', function: '() => 1' }),
    );
    const evaled = await scriptsOn.tools.call(agent, { tool: 'browser.eval', name: 'up', function: '() => 1' });
    const noFiles = await refusal(
      scriptsOn.tools.call(agent, { tool: 'browser.upload', name: 'up', selector: '#f', files: ['hello.txt'] }),
    );

    // Assert
    should(filesOn.browser.uploads).have.length(1);
    should(stillOff.message).equal(PAGE_SCRIPTS_OFF);
    should(evaled.summary).be.a.String();
    should(noFiles.message).equal(FILES_OFF);
  });

  it('AC5 reads the switch fresh on every call: turning Browsers off refuses the very next act', async () => {
    // Arrange
    let on = true;
    const { tools } = await harness({ control: () => ({ allows: async (_ferret, kind) => on && kind === 'browser' }) });
    await tools.call(agent, { tool: 'browser.open', name: 'app' });

    // Act
    on = false;
    const refused = await refusal(tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' }));

    // Assert
    should(refused.message).equal(BROWSERS_OFF);
  });
});

const phone = { by: 'human', deviceId: 'phone-1' } as const;
const takeOver = (tools: BrowserTools, key: string, by: typeof phone | { by: 'local' } = { by: 'local' }) =>
  tools.control('s1', { action: 'takeover', key }, by);
const handBack = (tools: BrowserTools, key: string) =>
  tools.control('s1', { action: 'handback', key }, { by: 'local' });

describe('the browser tools — take over and hand back', () => {
  it('refuses the agent a page a person took over, until they hand it back', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });

    // Act
    const view = await takeOver(tools, 'app', phone);
    const refused = await refusal(tools.call(agent, { tool: 'browser.click', name: 'app', selector: 'a' }));
    const read = await refusal(tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' }));
    const byPerson = await tools.call(person, { tool: 'browser.click', name: 'app', selector: 'a' });
    const handedBack = await handBack(tools, 'app');
    const allowed = await tools.call(agent, { tool: 'browser.click', name: 'app', selector: 'a' });

    // Assert
    should(view.takeovers).deepEqual([
      { surface: 'browser', id: 'p1', name: 'app', by: phone, since: '2026-11-06T09:00:00.000Z' },
    ]);
    should(view.driving).deepEqual([]);
    should(refused).match({ code: 'taken_over', message: 'A person has taken over %browser:app; wait or ask them.' });
    should(read.code).equal('taken_over');
    should(byPerson.summary).startWith('Done on %browser:app');
    should(handedBack.takeovers).deepEqual([]);
    should(allowed.summary).startWith('Done on %browser:app');
    // Only the person's click and the agent's click after the hand-back reached the page.
    should(browser.acts).deepEqual(['click', 'click']);
  });

  it('refuses every pointer tool on a page a person took over, and touches nothing', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    await takeOver(tools, 'app');
    const calls: BrowserToolCall[] = [
      { tool: 'browser.hover', name: 'app', ref: 'e1' },
      { tool: 'browser.drag', name: 'app', fromRef: 'e1', toRef: 'e2' },
      { tool: 'browser.mouse', name: 'app', action: 'up' },
      { tool: 'browser.press', name: 'app', keys: ['Enter'] },
      { tool: 'browser.scroll', name: 'app', pages: 1 },
      { tool: 'browser.select', name: 'app', ref: 'e1', values: ['a'] },
      { tool: 'browser.check', name: 'app', ref: 'e1', checked: true },
      { tool: 'browser.fill_form', name: 'app', fields: [{ ref: 'e1', text: 'a' }] },
      { tool: 'browser.highlight', name: 'app', clear: true },
    ];

    // Act
    const refused = await Promise.all(calls.map(call => refusal(tools.call(agent, call))));

    // Assert
    should(refused.map(error => error.code)).deepEqual(calls.map(() => 'taken_over'));
    should(browser.acts).deepEqual([]);
  });

  it('refuses the agent only the page a person holds, and lets it keep working on every other', async () => {
    // Arrange — two pages; the person takes `login` to type a password.
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    await tools.call(agent, { tool: 'browser.open', name: 'login' });
    await takeOver(tools, 'login');

    // Act
    const onHeld = await Promise.all(
      (
        [
          { tool: 'browser.read', name: 'login', mode: 'text' },
          { tool: 'browser.type', name: 'login', selector: '#password', text: 'x' },
          { tool: 'browser.close', name: 'login' },
        ] as const
      ).map(async call => (await refusal(tools.call(agent, call))).code),
    );
    const elsewhere = await tools.call(agent, { tool: 'browser.click', name: 'app', selector: 'a' });
    const opened = await tools.call(agent, { tool: 'browser.open', name: 'more' });

    // Assert
    should(onHeld).deepEqual(['taken_over', 'taken_over', 'taken_over']);
    should(elsewhere.summary).startWith('Done on %browser:app');
    should(opened.summary).startWith('Opened %browser:more');
    should(browser.acts).deepEqual(['click']);
  });

  it('refuses an act already queued when the takeover lands, from inside the page’s own queue', async () => {
    // Arrange — the guard runs where the real service runs it; a takeover between the agent's checks and its turn in
    // the queue still wins.
    const { browser, control, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    const original = browser.actOnPage.bind(browser);
    browser.actOnPage = async (sessionId, key, action, guard) => {
      await control.takeover('s1', { surface: 'browser', id: 'p1' }, { by: 'local' });
      return await original(sessionId, key, action, guard);
    };

    // Act
    const raced = await refusal(tools.call(agent, { tool: 'browser.click', name: 'app', selector: 'a' }));

    // Assert
    should(raced.code).equal('taken_over');
    should(browser.acts).deepEqual([]);
  });

  it('refuses a page script queued when a person takes the page over, from inside the page’s own queue', async () => {
    // Arrange
    const { browser, control, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    const original = browser.scriptOnPage.bind(browser);
    browser.scriptOnPage = async (sessionId, key, script, guard) => {
      await control.takeover('s1', { surface: 'browser', id: 'p1' }, { by: 'local' });
      return await original(sessionId, key, script, guard);
    };
    let ran = false;
    browser.duringScript = () => {
      ran = true;
    };

    // Act
    const raced = await refusal(tools.call(agent, { tool: 'browser.eval', name: 'app', function: '() => 1' }));

    // Assert
    should(raced.code).equal('taken_over');
    should(ran).be.false();
  });

  it('hides a held page from the agent’s list, and still shows it to the person', async () => {
    // Arrange
    const { tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    await tools.call(agent, { tool: 'browser.open', name: 'login' });
    const before = await tools.call(agent, { tool: 'browser.list' });

    // Act
    await takeOver(tools, 'login');
    const byAgent = await tools.call(agent, { tool: 'browser.list' });
    const byPerson = await tools.call(person, { tool: 'browser.list' });
    await handBack(tools, 'login');
    const after = await tools.call(agent, { tool: 'browser.list' });

    // Assert
    const names = (answer: { surfaces?: readonly { name?: string }[] }) => answer.surfaces?.map(row => row.name);
    should(names(before)).deepEqual(['app', 'login']);
    should(names(byAgent)).deepEqual(['app']);
    should(names(byPerson)).deepEqual(['app', 'login']);
    should(names(after)).deepEqual(['app', 'login']);
  });

  it('lets a person’s own calls through on a held page, by tool and by route', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    (browser.pages[0] as FakePage).text = 'the page says hi';
    await takeOver(tools, 'app');

    // Act
    const read = await tools.call(person, { tool: 'browser.read', name: 'app', mode: 'text' });
    const clicked = await tools.call(person, { tool: 'browser.click', name: 'app', selector: 'a' });
    const typed = await tools.call(person, { tool: 'browser.type', name: 'app', selector: '#q', text: 'x' });
    const byRoute = await personRoute(tools, { tool: 'browser.click', name: 'app', selector: 'a' });

    // Assert
    should(read.output).equal('the page says hi');
    should(clicked.summary).startWith('Done on %browser:app');
    should(typed.summary).startWith('Done on %browser:app');
    should(byRoute).be.ok();
    should(browser.acts).deepEqual(['read', 'click', 'type', 'click']);
  });
});

describe('the browser tools — who took a page over, as the control route records it', () => {
  it('records the device a takeover came from, and the box itself when the owner took it at the machine', async () => {
    // Arrange
    const { tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    await tools.call(agent, { tool: 'browser.open', name: 'docs' });
    const post = (kind: 'device' | 'host', key: string) => {
      const { call } = callOf({
        method: 'POST',
        path: '/v1/ferrets/s1/surfaces/browser/control',
        body: { action: 'takeover', key },
        kind,
      });
      const withSession = { ...call, params: new Map([['ferretId', 's1']]) } as unknown as CallContext;
      return Promise.resolve(controlRoutes(tools)['POST /v1/ferrets/:ferretId/surfaces/browser/control'](withSession));
    };

    // Act
    await post('device', 'app');
    await post('host', 'docs');
    const view = await tools.controlView('s1');

    // Assert
    should(view.takeovers.map(takeover => [takeover.name, takeover.by])).deepEqual([
      ['app', { by: 'human', deviceId: 'd1' }],
      ['docs', { by: 'local' }],
    ]);
  });
});

describe('the browser tools — a takeover refusal on the route', () => {
  it('answers 409 "taken_over" in the agent’s own words when a ferret’s credential reaches the tools route', async () => {
    // Arrange — the gate keeps a ferret off this route; the handler still maps a refusal the way the agent reads it.
    const { tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    await takeOver(tools, 'app');
    const { call } = callOf({
      method: 'POST',
      path: '/v1/ferrets/s1/surfaces/browser/tools',
      body: { tool: 'browser.click', name: 'app', selector: 'a' },
      kind: 'agent',
    });
    const withSession = { ...call, params: new Map([['ferretId', 's1']]) } as unknown as CallContext;

    // Act
    const refused = await failure(
      Promise.resolve(controlRoutes(tools)['POST /v1/ferrets/:ferretId/surfaces/browser/tools'](withSession)),
    );

    // Assert
    should(refused).be.instanceOf(ApiError);
    should((refused as ApiError).status).equal(409);
    should((refused as ApiError).code).equal('taken_over');
    should((refused as ApiError).message).equal('A person has taken over %browser:app; wait or ask them.');
  });
});

describe('the browser tools — a wait ends the moment a person takes the page over', () => {
  /** A clock whose sleeps return at once, so a test can act "while the agent waited". */
  function sleeping() {
    const base = fixedClock();
    const slept: number[] = [];
    const onSleep: (() => Promise<void>)[] = [];
    const clock: DrivenClock = {
      ...base,
      sleep: async ms => {
        slept.push(Number(ms));
        await onSleep.shift()?.();
      },
    };
    return { clock, slept, onSleep };
  }

  it('waits out a plain time, a second at a time, while nobody holds the page', async () => {
    // Arrange
    const { clock, slept } = sleeping();
    const { browser, tools } = await harness({ clock });
    await tools.call(agent, { tool: 'browser.open', name: 'app' });

    // Act
    const result = await tools.call(agent, { tool: 'browser.wait_for', name: 'app', time: 2_500 });

    // Assert
    should(result).deepEqual({ summary: 'Waited 2500 ms on %browser:app.', matched: true });
    should(slept).deepEqual([1_000, 1_000, 500]);
    should(browser.lifecycles).deepEqual([]);
  });

  it('stops a plain wait the moment a person takes the page over', async () => {
    // Arrange
    const { clock, slept, onSleep } = sleeping();
    const { tools } = await harness({ clock });
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    onSleep.push(async () => {
      await takeOver(tools, 'app');
    });

    // Act
    const stopped = await refusal(tools.call(agent, { tool: 'browser.wait_for', name: 'app', time: 5_000 }));

    // Assert
    should(stopped.code).equal('taken_over');
    should(slept).have.length(1);
  });

  it('stops a wait between slices the moment a person takes the page over', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    browser.lifecycleReplies.push({ reply: { matched: false } });
    browser.beforeLifecycle.push(
      async () => undefined,
      async () => {
        await takeOver(tools, 'app');
      },
    );

    // Act
    const stopped = await refusal(
      tools.call(agent, { tool: 'browser.wait_for', name: 'app', text: 'Never', timeoutMs: 5_000 }),
    );

    // Assert — the first slice ran; the takeover landed before the second, which was refused in the page's queue.
    should(stopped.code).equal('taken_over');
    should(browser.lifecycles).have.length(1);
  });
});

describe('the browser tools — what a takeover, a hand-over and an ask outlive', () => {
  it('rebuilds them from the journal the first time a session is asked about, retrying a journal it could not read', async () => {
    // Arrange — a previous run: the agent opened `app` (asking the owner) and `second` (asking, with words), a person
    // opened `mine`, then took `app` over and handed `mine` on.
    const before = await harness();
    await before.tools.call(agent, { tool: 'browser.open', name: 'app', askOwner: true });
    await before.tools.call(agent, { tool: 'browser.open', name: 'second', askOwner: 'Paste the code.' });
    await before.tools.call(person, { tool: 'browser.open', name: 'mine' });
    await takeOver(before.tools, 'app');
    await before.tools.control('s1', { action: 'handover', key: 'mine' }, { by: 'local' });
    const restarted = await harness({ browser: before.browser, journal: before.events });
    restarted.journal.unreadable = 1;

    // Act — the first read of the journal fails and is retried, never remembered as empty.
    const unreadable = await failure(
      restarted.tools.call(agent, { tool: 'browser.click', name: 'app', selector: 'a' }),
    );
    const held = await refusal(restarted.tools.call(agent, { tool: 'browser.click', name: 'app', selector: 'a' }));
    const handed = await restarted.tools.call(agent, { tool: 'browser.click', name: 'mine', selector: 'a' });
    const view = await restarted.tools.controlView('s1');

    // Assert
    should(unreadable).be.instanceOf(Error);
    should(held.code).equal('taken_over');
    should(handed.summary).startWith('Done on %browser:mine');
    should(view.takeovers.map(takeover => takeover.name)).deepEqual(['app']);
    should(view.handed.map(entry => entry.name)).deepEqual(['mine']);
    // The ask on `app` ended with the takeover that followed it; the one on `second` still stands.
    should(view.asked.map(entry => entry.name)).deepEqual(['second']);
    should(view.asked.map(entry => entry.message)).deepEqual(['Paste the code.']);
    should(restarted.journal.reads).equal(2);
  });

  it('clears an ask when a person takes the page over or hands it back, not when the agent reads', async () => {
    // Arrange
    const { tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'one', askOwner: true });
    await tools.call(agent, { tool: 'browser.open', name: 'two', askOwner: true });

    // Act
    await tools.call(agent, { tool: 'browser.read', name: 'one', mode: 'text' });
    const standing = (await tools.controlView('s1')).asked.length;
    await takeOver(tools, 'one');
    const taken = (await tools.controlView('s1')).asked.map(entry => entry.name);
    await handBack(tools, 'two');
    const handedBack = (await tools.controlView('s1')).asked.map(entry => entry.name);

    // Assert
    should(standing).equal(2);
    should(taken).deepEqual(['two']);
    should(handedBack).deepEqual([]);
  });

  it('drops an opened page and its ask once the page itself is gone', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app', askOwner: true });

    // Act — closed by a person's hand, outside the tools, so nothing forgot it.
    browser.pages.length = 0;
    const view = await tools.controlView('s1');

    // Assert
    should([view.opened, view.asked]).deepEqual([[], []]);
  });
});

describe('the browser tools — two ferrets on one browser profile', () => {
  const other: ToolCaller = { kind: 'agent', sessionId: 's2' };

  it('leads a ferret whose page stood on a worker computer back there, and not to a page of this one', async () => {
    const { browser, tools } = await harness();
    Object.assign(browser, {
      stoodOn: (_session: string, name: string) => (name === 'wiki' ? 'office-box' : undefined),
    });

    const gone = await refusal(tools.call(agent, { tool: 'browser.click', name: 'wiki', selector: 'a' }));
    const never = await refusal(tools.call(agent, { tool: 'browser.click', name: 'docs', selector: 'a' }));

    should(gone.code).equal('not_found');
    should(gone.message).startWith('%browser:wiki stood on office-box and is closed');
    should(gone.message).containEql('fy remote open');
    should(never.message).containEql('There is no %browser:docs in this session');
  });

  it('answers "not found" for another ferret’s page, and holds one ferret’s page for that ferret only', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    await tools.call(other, { tool: 'browser.open', name: 'app' });
    await tools.call(agent, { tool: 'browser.open', name: 'only-mine' });

    // Act
    const missing = await refusal(tools.call(other, { tool: 'browser.click', name: 'only-mine', selector: 'a' }));
    const byId = await refusal(tools.call(other, { tool: 'browser.click', name: 'p1', selector: 'a' }));
    await takeOver(tools, 'app');
    const heldForS1 = await refusal(tools.call(agent, { tool: 'browser.click', name: 'app', selector: 'a' }));
    const freeForS2 = await tools.call(other, { tool: 'browser.click', name: 'app', selector: 'a' });
    const listed = await tools.call(other, { tool: 'browser.list' });

    // Assert
    should(missing.code).equal('not_found');
    should(missing.message).containEql('There is no %browser:only-mine in this session');
    should(byId.code).equal('not_found');
    should(heldForS1.code).equal('taken_over');
    should(freeForS2.summary).startWith('Done on %browser:app');
    should(listed.surfaces?.map(row => row.id)).deepEqual(['p2']);
    // `s2` acted on ITS page `p2`, never on the held `p1`.
    should(browser.acts).deepEqual(['click']);
  });

  it('counts a popup as its opener’s page: the opener’s ferret may use it, no other may, and a person’s popup stays theirs', async () => {
    // Arrange
    const { browser, tools } = await harness();
    await tools.call(agent, { tool: 'browser.open', name: 'app' });
    await tools.call(person, { tool: 'browser.open', name: 'mine' });
    const mine = browser.pages.find(page => page.name === 'mine') as FakePage;
    browser.pages.push(
      { id: 'pop-1', url: 'https://example.test/pop', title: 'Popup', text: '', session: 's1', openerId: 'p1' },
      { id: 'pop-2', url: 'https://example.test/pop', title: 'Popup', text: '', session: 's1', openerId: mine.id },
    );

    // Act
    const ofMine = await tools.call(agent, { tool: 'browser.click', name: 'pop-1', selector: 'a' });
    const ofTheirs = await refusal(tools.call(agent, { tool: 'browser.click', name: 'pop-2', selector: 'a' }));
    const byOther = await refusal(
      tools.call({ kind: 'agent', sessionId: 's2' }, { tool: 'browser.click', name: 'pop-1', selector: 'a' }),
    );

    // Assert
    should(ofMine.summary).startWith('Done on %browser:pop-1');
    should(ofTheirs.code).equal('forbidden');
    should(byOther.code).equal('not_found');
  });
});

describe('the address of a ferret’s page, for the plugin that reads it on its behalf (pageAddressOf)', () => {
  const TOKEN_URL = 'https://app.example.test:8443/cb/reset?token=SECRET-TOKEN#frag-SECRET';
  const mine = { by: 'agent', sessionId: 's1' } as const;

  /** A ferret `s1` with its own page `app` at `url`, and the owner's Browsers switch as `reader` answers it. */
  async function world(reader: () => AgentControlReader | undefined, url = TOKEN_URL) {
    const made = await harness({ control: reader });
    made.browser.pages.push({ id: 'p1', name: 'app', url, title: 'App', text: '', session: 's1', openedBy: mine });
    return made;
  }

  it('PA1 refuses, in the agents’ sentence, while Browsers is off or the port is unbound, and reads no page', async () => {
    const off = switches('files', 'scripts');
    for (const reader of [() => off.reader, () => undefined]) {
      const { tools, browser } = await world(reader);
      let looked = 0;
      const status = browser.status;
      browser.status = async (sessionId: string) => {
        looked += 1;
        return await status(sessionId);
      };
      const refused = await failure(tools.pageAddressOf('s1', 'app'));
      should(refused).be.instanceOf(ApiError);
      should((refused as ApiError).status).equal(403);
      should((refused as ApiError).code).equal('forbidden');
      should((refused as ApiError).message).equal(agentControlRefusal('browser'));
      should(looked).equal(0);
    }
    should(off.asked[0]).deepEqual(['s1', 'browser']);
  });

  it('PA2 answers the page’s origin and nothing after it while Browsers is on: no path, query, fragment or credentials', async () => {
    const { reader } = switches('browser');
    const { tools } = await world(() => reader);

    const answer = await tools.pageAddressOf('s1', 'app');

    should(answer).equal('https://app.example.test:8443');
    should(String(answer)).not.containEql('SECRET');
    should(await (await world(() => reader, 'http://user:pw@host.test/p?x=1')).tools.pageAddressOf('s1', 'app')).equal(
      'http://host.test',
    );
  });

  it('PA3 reads the switch live on every call: a ferret switched off after an answer is refused the next time', async () => {
    let on = true;
    const { tools } = await world(() => ({ allows: async () => on }));

    should(await tools.pageAddressOf('s1', 'app')).equal('https://app.example.test:8443');
    on = false;
    const refused = await failure(tools.pageAddressOf('s1', 'app'));

    should((refused as ApiError).message).equal(agentControlRefusal('browser'));
  });

  it('PA4 never answers another ferret’s page of the same name: each is looked up in its own listing only', async () => {
    const { reader } = switches('browser');
    const { tools, browser } = await world(() => reader);
    browser.pages.push({
      id: 'p2',
      name: 'app',
      url: 'https://other.example.test/',
      title: 'Other',
      text: '',
      session: 's2',
      openedBy: { by: 'agent', sessionId: 's2' },
    });

    should(await tools.pageAddressOf('s1', 'app')).equal('https://app.example.test:8443');
    should(await tools.pageAddressOf('s2', 'app')).equal('https://other.example.test');
    should(await tools.pageAddressOf('s3', 'app')).be.undefined();
  });

  it('PA5 answers nothing when there is no such page, or the page is a person’s, or a person holds it, or has no web address', async () => {
    const { reader } = switches('browser');
    const { tools, browser } = await world(() => reader);
    browser.pages.push(
      {
        id: 'p2',
        name: 'theirs',
        url: 'https://theirs.test/',
        title: '',
        text: '',
        session: 's1',
        openedBy: { by: 'local' },
      },
      { id: 'p3', name: 'blank', url: 'about:blank', title: '', text: '', session: 's1', openedBy: mine },
      { id: 'p4', name: 'odd', url: 'not a url', title: '', text: '', session: 's1', openedBy: mine },
    );

    should(await tools.pageAddressOf('s1', 'missing')).be.undefined();
    should(await tools.pageAddressOf('s1', 'theirs')).be.undefined();
    should(await tools.pageAddressOf('s1', 'blank')).be.undefined();
    should(await tools.pageAddressOf('s1', 'odd')).be.undefined();
    await takeOver(tools, 'app');
    should(await tools.pageAddressOf('s1', 'app')).be.undefined();
  });
});

describe('the browser tools — a page read is masked by the sliced door (CORE-4c-4)', () => {
  const FAKE_PAIRING = '#v1;a=127.0.0.1:9;c=FAKEFAKE;fp=00';

  for (const [who, caller] of [
    ['an agent', agent],
    ['a person', person],
  ] as const)
    it(`masks ${who}'s read text through textAsync, with the address rule, and equals the old synchronous result`, async () => {
      // Arrange
      const { browser, tools, kernel } = await harness();
      await tools.call(agent, { tool: 'browser.open', name: 'app', url: 'https://example.test/' });
      const words = `the password is ${SECRET}, see https://x.test/pair${FAKE_PAIRING} and ${SECRET} again`;
      (browser.pages[0] as FakePage).text = words;
      const old = await tools.call(caller, { tool: 'browser.read', name: 'app', mode: 'text' });
      const asked: SlicedCalls = { sync: [], sliced: [] };
      (kernel.kernel as { redaction: unknown }).redaction = withAddressRule(slicedRedaction(SECRET, asked));

      // Act
      const now = await tools.call(caller, { tool: 'browser.read', name: 'app', mode: 'text' });

      // Assert
      should(now.output).containEql(`the password is ${'*'.repeat(SECRET.length)}`);
      should(JSON.stringify(now)).not.containEql(SECRET);
      should(now.output).containEql(HIDDEN_FRAGMENT);
      should(JSON.stringify(now)).not.containEql('FAKEFAKE');
      // The old result (the plain stand-in has no address rule): the same but for the hidden fragment.
      should(now.output).equal((old.output as string).replace(FAKE_PAIRING, HIDDEN_FRAGMENT));
      should(asked.sliced).eql([words]);
      should(asked.sync.some(text => text.includes(SECRET))).be.false();
    });
});

describe('the browser tools — every write is counted at the one gate, for a sign-in run watching the tab', () => {
  const LOGIN = 'https://login.example.com/step';

  /** A world over the REAL handlers whose act runner is the counted one: what a run would read, and whether one act is in flight. */
  async function counted() {
    const browser = new FakeBrowser();
    const acts = new TabActs();
    const world = await harness({ browser, acts });
    await world.tools.call(agent, { tool: 'browser.open', name: 'app', url: LOGIN });
    const page = (browser.pages[0] as FakePage).id;
    return {
      ...world,
      acts,
      page,
      since: actsSince(acts, 's1', page),
      busy: acts.busy('s1', page, 'https://login.example.com'),
      writes: () => world.kernel.acts.filter(act => act.outcome === 'ran' && WRITE_OPS.has(act.op)).length,
    };
  }
  const WRITE_OPS: ReadonlySet<string> = new Set(
    Object.entries(OP_EFFECTS)
      .filter(([, effects]) => (effects as readonly string[]).includes('writes'))
      .map(([op]) => op),
  );

  it('should name the box a click pressed, and count a key press, a type and a filled form with a submit as other', async () => {
    const { tools, since } = await counted();
    await tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#later' });
    await tools.call(agent, { tool: 'browser.press', name: 'app', keys: ['Enter'] });
    await tools.call(agent, { tool: 'browser.type', name: 'app', selector: '#u', text: 'abc', submit: true });
    await tools.call(agent, { tool: 'browser.fill_form', name: 'app', fields: [{ selector: '#u', text: 'abc' }] });
    should(since()).eql([
      { by: 'ferret', what: 'click', selector: '#later' },
      { by: 'ferret', what: 'other' },
      { by: 'ferret', what: 'other' },
      { by: 'ferret', what: 'other' },
    ]);
  });

  it("should count the person's route navigate and type too, as writes nobody announced", async () => {
    const { tools, since } = await counted();
    await personRoute(tools, { tool: 'browser.navigate', name: 'app', url: 'https://login.example.com/next' });
    await personRoute(tools, { tool: 'browser.type', name: 'app', selector: '#u', text: 'abc' });
    should(since()).eql([
      { by: 'ferret', what: 'other' },
      { by: 'ferret', what: 'other' },
    ]);
  });

  it('should be in flight while the act runs, and counted when it ends, also when it failed', async () => {
    const { browser, tools, since, busy } = await counted();
    let during: boolean | undefined;
    browser.failOn.set('click', () => {
      during = busy();
      return new Error('the page went away');
    });
    await failure(tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#later' }));
    should(during).be.true();
    should(busy()).be.false();
    should(since()).eql([{ by: 'ferret', what: 'click', selector: '#later' }]);
  });

  it('should never list an act a hold refused: the list only grows and keeps its places', async () => {
    const { browser, kernel, tools, page, since } = await counted();
    await tools.call(agent, { tool: 'browser.type', name: 'app', selector: '#u', text: 'a' });
    kernel.hold(pageTarget(page), 'held', ['press']);
    await failure(tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#later' }));
    should(browser.acts).not.containEql('click');
    should(since()).have.length(1);
    kernel.release(pageTarget(page));
    await tools.call(agent, { tool: 'browser.click', name: 'app', selector: '#now' });
    should(since()).eql([
      { by: 'ferret', what: 'other' },
      { by: 'ferret', what: 'click', selector: '#now' },
    ]);
  });

  it('should give a page the ferret opened its address, on the ferret and not on a tab of its own', async () => {
    const { tools, acts } = await counted();
    const elsewhere = actsSince(acts, 's1', 'p-none');
    await tools.call(agent, { tool: 'browser.open', name: 'other', url: 'https://elsewhere.example.net/news' });
    should(elsewhere()).eql([{ by: 'ferret', what: 'other', address: 'https://elsewhere.example.net/news' }]);
  });

  it('should leave a read, a wait and a picture off the list', async () => {
    const { tools, since } = await counted();
    await tools.call(agent, { tool: 'browser.read', name: 'app', mode: 'text' });
    await tools.call(agent, { tool: 'browser.screenshot', name: 'app' });
    should(since()).eql([]);
  });

  it('should count every write of every page tool, whichever tool made it', async () => {
    const { tools, since, writes } = await counted();
    const calls: BrowserToolCall[] = [
      { tool: 'browser.navigate', name: 'app', url: 'https://login.example.com/a' },
      { tool: 'browser.click', name: 'app', selector: '#a' },
      { tool: 'browser.type', name: 'app', selector: '#a', text: 'x' },
      { tool: 'browser.dialog', name: 'app', action: 'accept' },
      { tool: 'browser.emulate', name: 'app', reset: true },
      { tool: 'browser.hover', name: 'app', selector: '#a' },
      { tool: 'browser.drag', name: 'app', fromSelector: '#a', toSelector: '#b' },
      { tool: 'browser.mouse', name: 'app', action: 'move', x: 1, y: 2 },
      { tool: 'browser.press', name: 'app', keys: ['Tab'] },
      { tool: 'browser.scroll', name: 'app', deltaY: 100 },
      { tool: 'browser.select', name: 'app', selector: '#a', values: ['one'] },
      { tool: 'browser.check', name: 'app', selector: '#a', checked: true },
      { tool: 'browser.fill_form', name: 'app', fields: [{ selector: '#a', text: 'x' }] },
      { tool: 'browser.highlight', name: 'app', selector: '#a' },
      { tool: 'browser.eval', name: 'app', function: '() => 1' },
      { tool: 'browser.upload', name: 'app', selector: '#a', files: ['a.txt'] },
      { tool: 'browser.read', name: 'app', mode: 'text' },
      { tool: 'browser.screenshot', name: 'app' },
      { tool: 'browser.console', name: 'app' },
      { tool: 'browser.network', name: 'app', action: 'list' },
      { tool: 'browser.close', name: 'app' },
    ];
    let wrote = 0;
    for (const call of calls) {
      const before = { list: since().length, writes: writes() };
      await tools.call(agent, call).catch(() => undefined);
      const made = writes() - before.writes;
      // What the act runner let write is on the list, one for one: no tool leaves a write with no act.
      should({ tool: call.tool, listed: since().length - before.list }).eql({ tool: call.tool, listed: made });
      if (made > 0) wrote += 1;
    }
    should(wrote).be.aboveOrEqual(12);
  });
});

describe('the one gate that counts the writes, by who made them', () => {
  const PAGE = pageTarget('p9');
  const gateFor = (actor: Actor) => {
    const acts = new TabActs();
    const { kernel } = browserKernel({ actor });
    const gate = withCountedActs(kernel as unknown as KernelPorts, acts);
    return { gate, since: actsSince(acts, 's1', 'p9'), acts };
  };
  const nothing = async () => ({ status: 'done' }) as never;

  it('should count a ferret, the warden and the owner tools as the ferret, and the owner viewer as the owner', async () => {
    for (const [actor, expected] of [
      ['ferret', { by: 'ferret', what: 'other' }],
      ['warden', { by: 'ferret', what: 'other' }],
      ['owner-tools', { by: 'ferret', what: 'other' }],
      ['owner-viewer', { by: 'owner' }],
    ] as const) {
      const { gate, since } = gateFor(actor);
      await gate.act(PAGE, 'press', nothing);
      should({ actor, acts: since() }).eql({ actor, acts: [expected] });
    }
  });

  it("should count nothing for the Vault's own hand, nor for a read, and nothing for what the machine itself does", async () => {
    const own = gateFor('owner-input');
    await own.gate.act(PAGE, 'type', nothing);
    should(own.since()).eql([]);
    const reader = gateFor('ferret');
    await reader.gate.act(PAGE, 'read', async () => ({ kind: 'content' }) as never);
    should(reader.since()).eql([]);
    const machine = gateFor('ferret');
    await machineActOf(machine.gate.act)(PAGE, 'type', nothing);
    await machineActOf(machine.gate.act)(PAGE, 'navigate', nothing);
    should(machine.since()).eql([]);
    await machine.gate.act(PAGE, 'type', nothing);
    should(machine.since()).have.length(1);
  });

  it('should make an announcement good for the first write of its call only', async () => {
    const { gate, since } = gateFor('ferret');
    await announcing({ by: 'ferret', what: 'click', selector: '#a' }, async () => {
      await gate.act(PAGE, 'press', nothing);
      await gate.act(PAGE, 'press', nothing);
    });
    should(since()).eql([
      { by: 'ferret', what: 'click', selector: '#a' },
      { by: 'ferret', what: 'other' },
    ]);
  });

  it('should count every op the kernel says writes, and none it says only reads', async () => {
    for (const op of Object.keys(OP_EFFECTS) as Op[]) {
      const { gate, since } = gateFor('ferret');
      await gate.act(PAGE, op, nothing);
      const writes = (OP_EFFECTS[op] as readonly string[]).includes('writes');
      should({ op, counted: since().length }).eql({ op, counted: writes ? 1 : 0 });
    }
  });
});
