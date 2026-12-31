import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  type MachineView,
  type RuntimeCatalog,
  RuntimeCatalogSchema,
  type RuntimeView,
} from '../../../../../../contract/index.ts';
import { launchHref, RuntimesTab } from '../../../../../../app/features/fleet/runtimes/runtimes-tab.tsx';
import { runtimeWords } from '../../../../../../contract/index.ts';
import { conversationsHref } from '../../../../../../app/lib/conversations-link.ts';
import type { RuntimesClient } from '../../../../../../app/lib/client.ts';
import { interact, mount, must } from '../../../../support/dom.ts';
import { scanOf } from '../../import-wizard/scans.ts';
import {
  APPLIED,
  type Call,
  CHANGE_ID,
  credential,
  DATA,
  machine,
  READS,
  RUNTIMES,
  runtime,
  scripted,
  stagedFrom,
} from '../account-support.ts';
import { offline } from './support-a.ts';
import { credentialsOf } from './support-b.ts';

const APPLY = `POST /v1/runtimes/proposals/${CHANGE_ID}/apply`;

/** The page the shell draws this tab on: the daemon `d1`'s Settings › Runtimes. Links to other tabs are paths on it. */
const SETTINGS = '/d/d1/settings/runtimes/runtimes';

beforeEach(() => {
  window.history.pushState({}, '', SETTINGS);
});

afterEach(() => {
  window.location.hash = '';
  window.history.pushState({}, '', '/');
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 4; turn += 1) await new Promise(resolve => setImmediate(resolve));
  });
};

const click = async (container: ParentNode, selector: string): Promise<void> => {
  const element = must(container.querySelector<HTMLElement>(selector), selector);
  await interact(() => element.click());
};

const text = (container: ParentNode, selector: string): string =>
  must(container.querySelector(selector), selector).textContent ?? '';

/** Opens the Details fold of a runtime's page: what is inside it is not drawn while it is closed. */
const openDetails = async (container: ParentNode): Promise<HTMLElement> => {
  const fold = must(container.querySelector<HTMLElement>('[data-fold="runtime-parts"]'), 'the Details fold');
  if (fold.querySelector('[data-fold-body]') === null) await click(fold, '[data-fold-toggle]');
  return fold;
};

const catalog = (runtimes: readonly RuntimeView[]): RuntimeCatalog =>
  RuntimeCatalogSchema.parse({ ...RUNTIMES, runtimes });

const reads = (runtimes: readonly RuntimeView[] = RUNTIMES.runtimes) => ({
  ...READS({ ...DATA, runtimes: catalog(runtimes) }),
});

interface TabOptions {
  readonly routes?: Record<string, unknown>;
  readonly machine?: MachineView | null;
  readonly online?: boolean;
  readonly calls?: Call[];
  /** Replaces the scripted client (an unreachable daemon, one that never answers). */
  readonly client?: RuntimesClient;
}

const open = async (options: TabOptions = {}) => {
  const client = options.client ?? scripted(options.routes ?? reads(), options.calls);
  const view = await mount(
    <RuntimesTab
      client={client}
      machineName="studio-mac"
      machine={options.machine === undefined ? machine() : options.machine}
      online={options.online ?? true}
      checking={false}
      onRetry={() => undefined}
    />,
  );
  await settle();
  return view;
};

const page = async (name: string, options: TabOptions = {}) => {
  window.location.hash = `#machines/studio-mac/runtimes/${name}`;
  return await open(options);
};

const pageWith = async (overrides: Partial<RuntimeView> & { name: string }, options: TabOptions = {}) =>
  await page(overrides.name, { routes: reads([runtime(overrides)]), ...options });

describe('Runtimes tab list', () => {
  /** The rows in the order the page draws them: each agent's own rows under it. */
  const rowNames = (container: ParentNode): string[] =>
    [...container.querySelectorAll('[data-agent-row]')].map(row => row.getAttribute('data-agent-row') ?? '');
  const agentRow = (container: ParentNode, name: string): HTMLElement =>
    must(container.querySelector<HTMLElement>(`[data-agent-row="${name}"]`), `the row of ${name}`);

  it('is one list of agents with their runtimes under them: a name, the model, the agent and account on one small line, and no card for a login', async () => {
    const view = await open();
    const list = must(view.container.querySelector('[data-runtimes-tab] ul'), 'the list');
    expect(list.getAttribute('aria-label')).toBe('Runtimes');
    expect(view.container.querySelector('[data-login-card]')).toBeNull();
    expect(view.container.querySelector('[data-runtimes-group]')).toBeNull();
    expect(view.container.querySelectorAll('[data-agent-row]')).toHaveLength(5);
    expect(view.container.querySelectorAll('a[data-runtime-row]')).toHaveLength(5);
    // The default stands first under its agent; each agent's rows stand under that agent.
    expect(rowNames(view.container)[0]).toBe('claude-default');
    const claude = must(view.container.querySelector('[data-agent-group="claude-code"]'), 'the Claude Code agent');
    expect(claude.querySelector('.fy-agent-head__name')?.textContent).toBe('Claude Code');
    expect(claude.querySelector('[data-agent-row="claude-default"] .fy-agent-row__quiet')?.textContent).toBe('Default');
    expect(claude.querySelector('[data-agent-row="codex-default"]')).toBeNull();
    const codex = must(view.container.querySelector('[data-agent-group="codex"]'), 'the Codex agent');
    expect(codex.querySelector('.fy-agent-head__name')?.textContent).toBe('Codex');
    expect(codex.querySelector('[data-agent-row="codex-default"]')).not.toBeNull();
    // Line one: what one types, then the model; line two: the agent and the account.
    const row = agentRow(view.container, 'codex-default');
    expect(text(row, '.fy-agent-row__cli')).toBe('codex-default');
    expect(text(row, '.fy-agent-row__model')).toBe('GPT-6');
    expect(text(row, '.fy-agent-row__second')).toStartWith('Codex');
    // No model set for it: only its agent and account, never "no model".
    expect(agentRow(view.container, 'claude-review').querySelector('.fy-agent-row__model')).toBeNull();
    expect(text(view.container, '[data-agent-row="claude-review"] .fy-agent-row__second')).toStartWith('Claude Code');
    expect(text(view.container, '[data-agent-row="claude-default"] .fy-agent-row__model')).toEndWith('Sonnet 5.5');
    for (const each of view.container.querySelectorAll('[data-agent-row]'))
      expect(each.textContent).not.toContain('profile');
    // What works is not "ready": no dot, no state word, not even for a login whose renewal is due.
    expect(view.container.querySelector('[data-status-shape]')).toBeNull();
    expect(view.container.textContent).not.toContain('Ready');
    expect(view.container.textContent).not.toContain('Refresh due');
    const link = agentRow(view.container, 'claude-default').querySelector('a[data-runtime-row]');
    expect(link?.getAttribute('href')).toBe('#machines/studio-mac/runtimes/claude-default');
    expect(link?.textContent).toBe('Open');
    // A runtime carries no autonomous/interactive property, so no row is marked for it.
    expect(view.container.querySelector('[data-runtime-kind-badge]')).toBeNull();
    await view.unmount();
  });

  it('says on the row of a signed-out login that it is signed out, lists it after the ones that work, and the Sign in is on its page', async () => {
    const stuck = runtime({
      name: 'codex-work',
      harness: 'codex',
      credential: { id: 'codex-work', store: 'ferretry', status: 'needs_sign_in' },
    });
    const routes = reads([stuck, runtime({ name: 'claude-default' })]);
    const view = await open({ routes });
    expect(rowNames(view.container)).toEqual(['claude-default', 'codex-work']);
    const row = agentRow(view.container, 'codex-work');
    expect(text(row, '.fy-agent-row__problem')).toBe('Signed out');
    // The agent and the account on the second line, and the state beside them: never a composed "tool · source".
    expect(text(row, '.fy-agent-row__second')).toStartWith('Codex');
    expect(row.querySelector('[data-disable-toggle]'), 'a switch is for what can start').toBeNull();
    expect(row.querySelector('[data-runtime-help]')).toBeNull();
    const ready = agentRow(view.container, 'claude-default');
    expect(ready.querySelector('.fy-agent-row__problem')).toBeNull();
    expect(text(ready, '.fy-agent-row__second')).toStartWith('Claude Code');
    expect(ready.querySelector('[data-status-shape]')).toBeNull();
    await view.unmount();
    const own = await page('codex-work', { routes });
    expect(own.container.querySelectorAll('[data-runtime-sign-in]')).toHaveLength(1);
    expect(own.container.querySelector('[data-runtime-sign-in]')?.getAttribute('href')).toBe(
      '/d/d1/settings/logins/logins#machines/studio-mac/sign-ins/codex-work',
    );
    await own.unmount();
  });

  it('names a runtime whose login the machine no longer lists by its tool, never by an id or as unknown', async () => {
    const orphan = runtime({
      name: 'orphan',
      credential: { id: 'gone', store: 'ferretry', status: 'ready' },
    });
    const view = await open({ routes: reads([orphan]) });
    expect(view.container.querySelectorAll('a[data-runtime-row]')).toHaveLength(1);
    // The login the list does not hold is named from the runtime itself: its account word alone, never "… login".
    expect(runtimeWords([orphan], [], [orphan]).get('orphan')?.login).toBe('Claude');
    const card = text(view.container, '[data-agent-row="orphan"]');
    expect(card).toContain('Claude');
    expect(card).not.toMatch(/Claude Code login|Codex login/u);
    expect(view.container.textContent).not.toContain('Unknown login');
    expect(view.container.textContent).not.toContain('gone');
    await view.unmount();
  });

  it('O9-5 names the profile an import made in words on the runtime’s page, never claude-default, and names none on the row', async () => {
    const imported = runtime({ name: 'claude-default', profile: 'claude-default' });
    const list = await open({ routes: reads([imported]) });
    expect(text(list.container, '[data-agent-row="claude-default"]')).not.toContain('claude-default profile');
    expect(text(list.container, '[data-agent-row="claude-default"]')).not.toContain('Your Claude setup');
    await list.unmount();
    const own = await pageWith({ name: 'claude-default', profile: 'claude-default' });
    const details = await openDetails(own.container);
    expect(details.textContent).toContain('Parts of Your Claude setup');
    expect(details.textContent).not.toContain('Parts of claude-default');
    await own.unmount();
  });

  it('says on the row when the tool is not installed here, and its page has an Install that acts', async () => {
    const away = machine({
      tools: [
        { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
        { harness: 'codex', label: 'Codex', installed: false },
      ],
    });
    const view = await open({ machine: away });
    const row = agentRow(view.container, 'codex-default');
    expect(text(row, '.fy-agent-row__problem')).toBe('Not installed');
    expect(row.querySelector('[data-disable-toggle]'), 'no switch for a tool that cannot start').toBeNull();
    expect(view.container.querySelectorAll('.fy-agent-row__problem')).toHaveLength(1);
    // The agent itself says it is not here either, on its own line.
    expect(text(view.container, '[data-agent-group="codex"] .fy-agent-head__about')).toContain('Not installed');
    await view.unmount();
    // Install is an action on the runtime's page, never a link to a plugin Settings page the tool may not have.
    const own = await page('codex-default', { machine: away });
    expect(own.container.querySelector('[data-runtime-note="missing"] [data-install-panel="codex"]')).not.toBeNull();
    await own.unmount();

    const unknown = await open({ machine: null });
    expect(unknown.container.querySelector('.fy-agent-row__problem')).toBeNull();
    expect(unknown.container.querySelector('[data-install-panel]')).toBeNull();
    await unknown.unmount();
  });

  it('E10: no runtimes yet still lists every agent of the machine, each with its own Add that opens the form on it', async () => {
    const view = await open({ routes: reads([]) });
    expect(text(view.container, '[data-agents-about]')).toContain('What your ferrets run on, on studio-mac.');
    expect(view.container.querySelector('[data-agent-row]')).toBeNull();
    expect(
      [...view.container.querySelectorAll('[data-agent-group]')].map(each => each.getAttribute('data-agent-group')),
    ).toEqual(['claude-code', 'codex']);
    expect(text(view.container, '[data-add-agent="claude-code"]')).toBe('Add runtime');
    expect(text(view.container, '[data-add-agent="codex"]')).toBe('Add runtime');
    await click(view.container, '[data-add-agent="codex"]');
    expect(text(view.container, 'h3')).toBe('Add runtime');
    expect(window.location.hash).toBe('#machines/studio-mac/runtimes/add%3Acodex');
    expect(view.container.querySelector('[data-add-runtime-account="codex"]')).not.toBeNull();
    expect(view.container.querySelector('[data-add-runtime-account="claude-personal"]')).toBeNull();
    await view.unmount();
  });

  it('M3: a machine that is not set up says it has no runtimes, and still lets the person add the first one', async () => {
    const view = await open({ machine: machine({ setUp: false }) });
    const note = must(view.container.querySelector('[data-runtimes-not-set-up]'), 'not set up');
    expect(text(note, 'h3')).toBe('No runtimes on studio-mac yet');
    expect(note.textContent).toContain('Finish setting it up above to bring in your Claude Code and Codex setup');
    // A machine with no host login to import has no other way to its first runtime, so the card offers it.
    expect(text(note, 'button')).toBe('Add runtime');
    expect(note.querySelector('a')).toBeNull();
    expect(view.container.querySelector('[data-runtimes-tab]')).toBeNull();
    await click(view.container, '[data-runtimes-not-set-up] [data-add-runtime]');
    expect(text(view.container, 'h3')).toBe('Add runtime');
    expect(view.container.querySelector('[data-runtimes-not-set-up]')).toBeNull();
    await view.unmount();
  });

  it('reads the runtimes first, and says so while it waits', async () => {
    const waiting = await mount(
      <RuntimesTab
        client={{ call: () => new Promise<never>(() => undefined) }}
        machineName="studio-mac"
        machine={machine()}
        online
        checking={false}
        onRetry={() => undefined}
      />,
    );
    expect(text(waiting.container, '[data-loading="page"]')).toBe('Reading the runtimes on studio-mac…');
    await waiting.unmount();
  });

  it('a machine that does not answer shows one sentence and no list', async () => {
    const view = await open({ client: offline('no carrier') });
    expect(text(view.container, '[data-runtimes-failed]')).toContain('didn’t answer');
    expect(view.container.querySelector('[data-runtimes-tab]')).toBeNull();
    await view.unmount();
  });

  it('leaves out a runtime Ferretry made beside one the person added on the same login, and a link to it still opens it', async () => {
    const own = runtime({
      name: 'claude-glm-own',
      profile: 'Default',
      credential: { id: 'glm', store: 'environment', status: 'ready' },
    });
    const made = runtime({ name: 'claude-glm', credential: { id: 'glm', store: 'environment', status: 'ready' } });
    const routes = {
      ...reads([own, made]),
      'GET /v1/logins': credentialsOf(credential({ id: 'glm', store: 'environment', usedByDerived: ['claude-glm'] })),
    };
    const view = await open({ routes });
    expect(rowNames(view.container)).toEqual(['claude-glm-own']);
    await view.unmount();
    const linked = await page('claude-glm', { routes });
    expect(linked.container.querySelector('[data-runtime-page="claude-glm"]')).not.toBeNull();
    await linked.unmount();
  });

  it('lets a runtime take the name a hidden one of Ferretry’s would have, since that one is not on the list', async () => {
    const own = runtime({ name: 'claude-glm-own', credential: { id: 'glm', store: 'environment', status: 'ready' } });
    const made = runtime({ name: 'claude-glm', credential: { id: 'glm', store: 'environment', status: 'ready' } });
    const glm = credential({ id: 'glm', store: 'environment', usedByDerived: ['claude-glm'] });
    const routes = {
      ...reads([own, made]),
      'GET /v1/logins': credentialsOf(glm),
      'POST /v1/runtimes/proposals': (call: Call) => stagedFrom(call),
      [APPLY]: APPLIED,
    };
    const calls: Call[] = [];
    const hidden = runtimeWords([own, made], credentialsOf(glm).logins).get('claude-glm')?.name ?? '';
    const view = await page('claude-glm-own', { routes, calls });
    await click(view.container, '[data-runtime-page] [data-runtime-rename]');
    const input = must(view.container.querySelector<HTMLInputElement>('[data-runtime-rename-input]'), 'the field');
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, hidden);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(view.container.querySelector('[data-runtime-rename-problem]'), 'nothing visible has that name').toBeNull();
    await click(view.container, '[data-runtime-rename-save]');
    await settle();
    expect(
      calls
        .filter(call => call.route === 'POST /v1/runtimes/proposals')
        .map(call => (call.body as { change: unknown }).change),
    ).toEqual([{ kind: 'runtime.label', name: 'claude-glm-own', label: hidden }]);
    await view.unmount();
  });

  it('a link to a runtime that is gone says so on the list', async () => {
    const view = await page('nobody');
    expect(text(view.container, '[data-runtime-missing]')).toBe('That runtime is not on studio-mac any more.');
    expect(view.container.querySelectorAll('[data-runtime-row]')).toHaveLength(5);
    await view.unmount();
  });
});

describe('Runtimes tab: the agents', () => {
  const groups = (container: ParentNode): string[] =>
    [...container.querySelectorAll('[data-agent-group]')].map(each => each.getAttribute('data-agent-group') ?? '');

  it('lists every agent of machine.tools, in the one tool order, whatever order the machine names them', async () => {
    const view = await open({
      routes: reads([runtime({ name: 'claude-default' })]),
      machine: machine({
        tools: [
          { harness: 'codex', label: 'Codex', installed: true, command: '/usr/local/bin/codex' },
          { harness: 'opencode', label: 'OpenCode', installed: false },
          { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
        ],
      }),
    });
    const order = groups(view.container);
    expect(new Set(order)).toEqual(new Set(['claude-code', 'codex', 'opencode']));
    expect(order.indexOf('claude-code')).toBeLessThan(order.indexOf('codex'));
    expect(order.indexOf('codex')).toBeLessThan(order.indexOf('opencode'));
    // An agent that is not here stands all the same, says so, and offers its Add.
    expect(text(view.container, '[data-agent-group="opencode"] .fy-agent-head__about')).toContain('Not installed');
    expect(view.container.querySelector('[data-agent-group="opencode"] [data-add-agent="opencode"]')).not.toBeNull();
    // Its rows stand under it and "1 here" says how many.
    expect(text(view.container, '[data-agent-group="claude-code"] .fy-agent-head__about')).toContain('1 here');
    await view.unmount();
  });

  it('keeps a runtime of an agent the machine does not name, after the last agent, instead of dropping it', async () => {
    const view = await open({ routes: reads([runtime({ name: 'odd', harness: 'gemini-cli' })]) });
    expect(groups(view.container).at(-1)).toBe('gemini-cli');
    expect(view.container.querySelector('[data-agent-group="gemini-cli"] [data-agent-row="odd"]')).not.toBeNull();
    await view.unmount();
  });

  it('an agent with no account asks for one: Sign in for an account, Add key for a key, and the first press opens the form on it', async () => {
    const view = await open({
      routes: {
        ...reads([]),
        'GET /v1/logins': credentialsOf(),
        'GET /v1/logins/presets': {
          presets: [],
          tools: [
            { key: 'claude-code', label: 'Claude Code', accepts: ['anthropic'] },
            { key: 'opencode', label: 'OpenCode', accepts: ['api-key'] },
            { key: 'antigravity', label: 'Antigravity', machine: true },
          ],
        },
      },
      machine: machine({
        tools: [
          { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
          { harness: 'opencode', label: 'OpenCode', installed: true, command: '/usr/local/bin/opencode' },
          { harness: 'antigravity', label: 'Antigravity', installed: true, signIn: 'machine' },
        ],
      }),
    });
    expect(text(view.container, '[data-add-agent="claude-code"]')).toBe('Sign in');
    expect(view.container.querySelector('[data-add-agent="claude-code"]')?.getAttribute('aria-label')).toBe(
      'Sign in to Claude Code',
    );
    expect(text(view.container, '[data-add-agent="opencode"]')).toBe('Add key');
    // The agent that signs in on the machine has an account already (the machine's own): it is a plain Add.
    expect(text(view.container, '[data-add-agent="antigravity"]')).toBe('Add runtime');
    // The quiet line says what it takes, in the daemon's own words.
    expect(text(view.container, '[data-agent-group="claude-code"] .fy-agent-head__about')).toContain(
      'Signs in with your Claude account',
    );
    await click(view.container, '[data-add-agent="claude-code"]');
    expect(text(view.container, '[data-add-runtime-no-logins]')).toBe(
      'There is no account for Claude Code on studio-mac yet. Add one below.',
    );
    await view.unmount();
  });

  it('says a name a person gave first on line two of the row, and none when there is no name or it is the CLI name', async () => {
    const view = await open({
      routes: reads([
        runtime({ name: 'claude-a', label: 'Studio' }),
        runtime({ name: 'claude-b', label: 'claude-b' }),
        runtime({ name: 'claude-c' }),
      ]),
    });
    const called = (name: string) =>
      view.container.querySelector(`[data-agent-row="${name}"] .fy-agent-row__called`)?.textContent ?? null;
    expect(called('claude-a')).toBe('Studio');
    expect(called('claude-b')).toBeNull();
    expect(called('claude-c')).toBeNull();
    expect(
      must(view.container.querySelector('[data-agent-row="claude-a"] .fy-agent-row__second'), 'line two')
        .firstElementChild?.className,
    ).toContain('fy-agent-row__called');
    await view.unmount();
  });

  it('turns a button of an agent that has accounts into Add runtime', async () => {
    const view = await open();
    for (const key of ['claude-code', 'codex'])
      expect(text(view.container, `[data-add-agent="${key}"]`)).toBe('Add runtime');
    await view.unmount();
  });
});

describe('Runtimes tab: the account count of an agent', () => {
  const routesWith = (...logins: Record<string, unknown>[]) => ({
    ...reads([]),
    'GET /v1/logins': credentialsOf(...logins),
    'GET /v1/logins/presets': {
      presets: [],
      tools: [
        { key: 'claude-code', label: 'Claude Code', accepts: ['anthropic'] },
        { key: 'opencode', label: 'OpenCode', accepts: ['api-key'] },
      ],
    },
  });
  const both = machine({
    tools: [
      { harness: 'claude-code', label: 'Claude Code', installed: true, command: '/usr/local/bin/claude' },
      { harness: 'opencode', label: 'OpenCode', installed: true, command: '/usr/local/bin/opencode' },
    ],
  });
  const key = (id: string, offeredFor: readonly string[]) =>
    credential({
      id,
      store: 'environment',
      email: undefined,
      harnesses: ['claude-code', 'opencode'],
      offeredFor,
      usedBy: [],
    });

  it('does not count an Anthropic key (offered for Claude Code only) as an OpenCode account: the button still asks for a key', async () => {
    const view = await open({ routes: routesWith(key('anthropic-key', ['claude-code'])), machine: both });
    expect(text(view.container, '[data-add-agent="opencode"]')).toBe('Add key');
    expect(text(view.container, '[data-add-agent="claude-code"]')).toBe('Add runtime');
    await view.unmount();
  });

  it('counts a key that is offered for OpenCode, and the button turns into Add runtime', async () => {
    const view = await open({
      routes: routesWith(key('anthropic-key', ['claude-code']), key('glm-key', ['claude-code', 'opencode'])),
      machine: both,
    });
    expect(text(view.container, '[data-add-agent="opencode"]')).toBe('Add runtime');
    await view.unmount();
  });
});

/** The form that adds a runtime is reached by the detail `add:<agent>:<account>`: a link from an agent's Add, or from an account's page. */
const ADD_ON_PERSONAL = '#machines/studio-mac/runtimes/add%3Aclaude-code%3Aclaude-personal';

describe('Add runtime, from the tab', () => {
  const journey = async (view: Awaited<ReturnType<typeof open>>): Promise<void> => {
    // No id to type: the one the runtime gets is made for it and never drawn.
    expect(view.container.querySelector('[data-add-runtime-id]')).toBeNull();
    await click(view.container, '[data-change-submit]');
    await settle();
  };
  const openForm = async (options: TabOptions = {}) => {
    window.location.hash = ADD_ON_PERSONAL;
    return await open(options);
  };

  it('opens the form from an agent’s Add button in place of the list, and its way back returns to the list', async () => {
    const view = await open();
    await click(view.container, '[data-add-agent="claude-code"]');
    expect(text(view.container, 'h3')).toBe('Add runtime');
    expect(view.container.querySelector('[data-runtimes-tab]')).toBeNull();
    expect(text(view.container, '[data-page-back]')).toBe('Runtimes');
    await click(view.container, '[data-page-back]');
    expect(view.container.querySelector('[data-add-runtime-part]')).toBeNull();
    expect(view.container.querySelectorAll('[data-runtime-row]')).toHaveLength(5);
    await view.unmount();
  });

  it('opens on the agent and the account a link names', async () => {
    const view = await openForm();
    expect(text(view.container, 'h3')).toBe('Add runtime');
    expect(view.container.querySelector('[data-runtimes-tab]')).toBeNull();
    expect(
      view.container.querySelector<HTMLInputElement>('[data-add-runtime-account="claude-personal"] input')?.checked,
    ).toBe(true);
    await click(view.container, '[data-page-back]');
    expect(view.container.querySelectorAll('[data-runtime-row]')).toHaveLength(5);
    expect(window.location.hash).toBe('#machines/studio-mac/runtimes');
    await view.unmount();
  });

  it('adds a runtime, re-reads, ends on its ready page, and Back to Runtimes returns to the list that now has it', async () => {
    const made = runtime({ name: 'claude-default-2', label: 'Second Claude', profile: 'Default' });
    let created = false;
    const calls: Call[] = [];
    const view = await openForm({
      calls,
      routes: {
        ...reads(),
        'GET /v1/runtimes': () => catalog(created ? [...RUNTIMES.runtimes, made] : RUNTIMES.runtimes),
        'POST /v1/runtimes/proposals': (call: Call) => stagedFrom(call),
        [APPLY]: () => {
          created = true;
          return APPLIED;
        },
      },
    });
    await journey(view);
    expect(text(view.container, '[data-add-runtime-done]')).toContain('is ready');
    expect(view.container.querySelector('[data-add-runtime-name]')).toBeNull();
    await click(view.container, '[data-add-runtime-finish]');
    expect(view.container.querySelector('[data-add-runtime-part]')).toBeNull();
    expect(view.container.querySelectorAll('[data-runtime-row]')).toHaveLength(6);
    expect(window.location.hash).toBe('#machines/studio-mac/runtimes');
    await view.unmount();
  });
});

describe('a runtime’s own page', () => {
  it('shows the login and profile as links, with the profile’s size', async () => {
    const view = await page('claude-default');
    // The login is the title, the tool is said under it; no profile and no id in it.
    expect(text(view.container, '[data-runtime-title]')).toBe('Claude · personalClaude Code');
    expect(text(view.container, '[data-runtime-harness-about]')).toBe('Anthropic’s coding agent.');
    expect(text(view.container, '[data-runtime-page]')).toContain('Uses the sign-in on this machine');
    expect(text(view.container, '[data-runtime-page]')).not.toContain('Agent runtime');
    const login = must(view.container.querySelector('[data-runtime-credential]'), 'login link');
    expect(login.getAttribute('href')).toBe(
      '/d/d1/settings/logins/logins#machines/studio-mac/sign-ins/claude-personal',
    );
    expect(login.textContent).toContain('Claude · personal');
    expect(login.textContent).toContain('you@example.com (personal)');
    const profile = must(view.container.querySelector('[data-runtime-profile]'), 'profile link');
    expect(profile.getAttribute('href')).toBe('/d/d1/settings/runtimes/profiles#machines/studio-mac/profiles/Default');
    expect(profile.textContent).toBe('Change');
    expect((await openDetails(view.container)).textContent).toContain('4 layers · 2 parts');
    expect(view.container.querySelector('[data-runtime-note]')).toBeNull();
    await view.unmount();
  });

  // The list says "Claude Code · Agent work" and "Claude Code · Review" for two runtimes of one login and tool: so do their pages.
  it('tells runtimes of one login and one tool apart on their own pages and on Launch, as the list does', async () => {
    const read = async (name: string) => {
      const view = await page(name);
      const words = [text(view.container, '[data-runtime-title]'), text(view.container, '[data-runtime-launch]')];
      await view.unmount();
      return words;
    };
    const [agentTitle, agentLaunch] = await read('claude-agent');
    const [reviewTitle, reviewLaunch] = await read('claude-review');
    expect(agentTitle).not.toBe(reviewTitle);
    expect(agentLaunch).not.toBe(reviewLaunch);
  });

  it('the way back in the header returns to the list', async () => {
    const view = await page('claude-default');
    expect(text(view.container, '[data-page-back]')).toBe('Runtimes');
    await click(view.container, '[data-page-back]');
    expect(view.container.querySelector('[data-runtime-page]')).toBeNull();
    expect(view.container.querySelectorAll('[data-runtime-row]')).toHaveLength(5);
    expect(window.location.hash).toBe('#machines/studio-mac/runtimes');
    await view.unmount();
  });

  it('a link to a runtime that is gone says so above the list', async () => {
    const view = await page('ghost');
    expect(text(view.container, '[data-runtime-missing]')).toBe('That runtime is not on studio-mac any more.');
    expect(view.container.querySelectorAll('[data-runtime-row]')).toHaveLength(5);
    await view.unmount();
  });

  it('notes a missing tool, with the button to install it', async () => {
    const view = await page('claude-default', {
      machine: machine({
        tools: [{ harness: 'claude-code', label: 'Claude Code', installed: false }],
      }),
      // The card reads the scan: with none scripted it could not look, and says so instead of "Not on this computer yet".
      routes: {
        ...reads(),
        'GET /v1/runtimes/setup/scan': {
          ...scanOf({ claude: 'absent', codex: 'absent' }),
          tools: [
            {
              harness: 'claude-code',
              label: 'Claude Code',
              installed: false,
              install: { kind: 'runnable', command: 'download Claude Code', pinned: true },
            },
          ],
        },
      },
    });
    const note = must(view.container.querySelector('[data-runtime-note="missing"]'), 'missing note');
    expect(note.textContent).toContain('Not on this computer yet');
    expect(note.querySelector('a')).toBeNull();
    expect(note.querySelector('[data-install-panel="claude-code"]')).not.toBeNull();
    // "with the button to install it": the one button of the card.
    expect(note.querySelector('[data-install-run="claude-code"]')?.textContent).toBe('Install Claude Code');
    await view.unmount();
  });

  describe('Install of a missing tool (dsh)', () => {
    const DSH_COMMAND = 'about 1.3 GB on disk (the private Node 24 comes on top): download Node, then npm ci dsh';
    const scan = (tool: object) => ({
      machine: 'studio-mac',
      format: 'present',
      tools: [tool],
      harnesses: [],
      runtimes: [],
      updates: [],
      duplicates: [],
      notes: [],
      importing: { available: true },
    });
    const missingDsh = {
      harness: 'dsh',
      label: 'dsh',
      installed: false,
      optIn: true,
      install: { kind: 'runnable', command: DSH_COMMAND },
    };
    const dshMachine = () => machine({ tools: [{ harness: 'dsh', label: 'dsh', installed: false }] });
    const openDsh = async (extra: Record<string, unknown>, calls: Call[]) =>
      await pageWith(
        { name: 'dsh-deepseek', harness: 'dsh' },
        {
          machine: dshMachine(),
          calls,
          routes: { ...reads([runtime({ name: 'dsh-deepseek', harness: 'dsh' })]), ...extra },
        },
      );

    it('shows the size before anything is installed, then installs exactly what was shown', async () => {
      const calls: Call[] = [];
      const view = await openDsh(
        {
          'GET /v1/runtimes/setup/scan': scan(missingDsh),
          'POST /v1/runtimes/machine/tools/install': {
            outcomes: [{ harness: 'dsh', outcome: 'installed', command: DSH_COMMAND, output: [] }],
          },
        },
        calls,
      );
      await settle();
      expect(text(view.container, '[data-install-command]')).toBe(DSH_COMMAND);
      // Opening the card installs nothing.
      expect(calls.some(call => call.route === 'POST /v1/runtimes/machine/tools/install')).toBe(false);
      await click(view.container, '[data-runtime-note="missing"] [data-install-run="dsh"]');
      await settle();
      expect(calls.find(call => call.route === 'POST /v1/runtimes/machine/tools/install')?.body).toEqual({
        harnesses: ['dsh'],
        shown: [{ harness: 'dsh', command: DSH_COMMAND }],
      });
      await view.unmount();
    });

    it('says why when there is no way to install it from here, and offers no Install run', async () => {
      const view = await openDsh(
        {
          'GET /v1/runtimes/setup/scan': scan({
            harness: 'dsh',
            label: 'dsh',
            installed: false,
            install: {
              kind: 'no-package-manager',
              reason: 'No supported package manager.',
              manualCommand: 'npm i dsh',
            },
          }),
        },
        [],
      );
      await settle();
      expect(text(view.container, '[data-install-note]')).toBe(
        'No supported package manager. Run it yourself: npm i dsh',
      );
      expect(view.container.querySelector('[data-install-run]')).toBeNull();
      await view.unmount();
    });

    it('says so when the tool turns out to be installed already, and when the machine refuses', async () => {
      const installed = await openDsh(
        { 'GET /v1/runtimes/setup/scan': scan({ harness: 'dsh', label: 'dsh', installed: true }) },
        [],
      );
      await settle();
      expect(installed.container.querySelector('[data-install-panel]')).toBeNull();
      await installed.unmount();

      const refused = await openDsh(
        {
          'GET /v1/runtimes/setup/scan': scan(missingDsh),
          'POST /v1/runtimes/machine/tools/install': Object.assign(
            new Error('The install command changed; check the tool again'),
            { status: 409 },
          ),
        },
        [],
      );
      await settle();
      await click(refused.container, '[data-install-run="dsh"]');
      await settle();
      expect(text(refused.container, '[data-install-failed]')).toContain('The install command changed');
      await refused.unmount();

      const unreadable = await openDsh({ 'GET /v1/runtimes/setup/scan': new Error('down') }, []);
      await settle();
      expect(text(unreadable.container, '[data-install-note]').length).toBeGreaterThan(0);
      await unreadable.unmount();
    });
  });

  it('a login that is a key says it needs a key, with Add key', async () => {
    const view = await pageWith({
      name: 'claude-glm',
      credential: { id: 'claude-glm', store: 'environment', status: 'needs_sign_in' },
    });
    const note = must(view.container.querySelector('[data-runtime-note="sign-in"]'), 'the note');
    expect(note.textContent).toContain('This login needs a key');
    expect(note.textContent).toContain('Add it once and every runtime that uses it can launch.');
    expect(note.querySelector('[data-runtime-sign-in]')?.textContent).toBe('Add key');
    expect(note.textContent?.toLowerCase()).not.toContain('sign');
    await view.unmount();
  });

  it('a runtime on a key says which key pays; one on a sign-in says nothing of it', async () => {
    const routes = READS({
      ...DATA,
      runtimes: catalog([
        runtime({ name: 'claude-glm', credential: { id: 'claude-glm', store: 'environment', status: 'ready' } }),
      ]),
      credentials: credentialsOf(
        credential({
          id: 'claude-glm',
          store: 'environment',
          environment: {
            variables: [{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', secrets: ['GLM_API_KEY'], set: true }],
            quotaSource: 'transcript-pricing',
            missingSecrets: [],
            test: { available: false, reason: 'not here' },
          },
        }),
      ),
    });
    const view = await page('claude-glm', { routes });
    expect(text(view.container, '[data-runtime-pays]')).toBe('This runtime pays with the key GLM_API_KEY.');
    await view.unmount();
    const signedIn = await page('claude-default');
    expect(signedIn.container.querySelector('[data-runtime-pays]')).toBeNull();
    await signedIn.unmount();
  });

  it('a login that needs sign-in says so and links to where it is signed in', async () => {
    const view = await pageWith({
      name: 'claude-work',
      credential: { id: 'claude-work', store: 'ferretry', label: 'work', status: 'needs_sign_in' },
    });
    const note = must(view.container.querySelector('[data-runtime-note="sign-in"]'), 'sign-in note');
    expect(note.textContent).toContain('This login needs sign-in');
    expect(note.textContent).toContain('Sign in once and every runtime that uses it can launch.');
    expect(note.querySelector('[data-runtime-sign-in]')?.getAttribute('href')).toBe(
      '/d/d1/settings/logins/logins#machines/studio-mac/sign-ins/claude-work',
    );
    expect(view.container.querySelector('[data-runtime-note="refresh"]')).toBeNull();
    await view.unmount();
  });

  it('a login with a refresh due says nothing needs doing', async () => {
    const view = await page('claude-work');
    const note = must(view.container.querySelector('[data-runtime-note="refresh"]'), 'refresh note');
    expect(note.textContent).toContain('Refresh due');
    expect(note.textContent).toContain('Ferretry renews the sign-in when you launch. Nothing to do.');
    expect(view.container.querySelector('[data-runtime-note="sign-in"]')).toBeNull();
    await view.unmount();
  });

  it('lists the profile’s layers newest on top, numbered, with what each needs said beside it', async () => {
    const view = await page('claude-default');
    expect(view.container.querySelector('[data-runtime-layer]'), 'a closed fold draws nothing').toBeNull();
    await openDetails(view.container);
    const layers = [...view.container.querySelectorAll('[data-runtime-layer]')];
    expect(layers.map(layer => layer.getAttribute('data-runtime-layer'))).toEqual([
      'modelSets/Claude models',
      'settings/Claude settings',
      'skills/My skills',
      'instructions/Main instructions',
    ]);
    expect(layers.map(layer => layer.querySelector('span')?.textContent)).toEqual(['4', '3', '2', '1']);
    expect(text(view.container, '[data-runtime-layers] > p')).toBe('Newest on top · newer layer wins');
    const settings = must(view.container.querySelector('[data-runtime-layer="settings/Claude settings"]'), 'settings');
    expect(settings.textContent).toContain('Settings · Claude settings');
    expect(settings.querySelector('[data-tone]')?.textContent).toBe('Claude Code only');
    expect(settings.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('pend');
    const skills = must(view.container.querySelector('[data-runtime-layer="skills/My skills"]'), 'skills');
    expect(skills.querySelector('[data-tone]')?.textContent).toBe('Partly supported on Codex');
    expect(skills.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('warn');
    const plain = must(
      view.container.querySelector('[data-runtime-layer="instructions/Main instructions"]'),
      'instructions',
    );
    expect(plain.querySelector('[data-tone]')).toBeNull();
    await view.unmount();
  });

  it('marks a layer this harness skips, dimmed, and warns about a hook whose command is not found', async () => {
    const codex = await page('codex-default');
    await openDetails(codex.container);
    const skipped = must(
      codex.container.querySelector('[data-runtime-layer="settings/Claude settings"]'),
      'skipped layer',
    );
    const words = [...skipped.querySelectorAll('[data-tone]')].map(badge => badge.textContent);
    expect(words).toEqual(['Skipped on Codex', 'Claude Code only']);
    expect(skipped.className).toContain('opacity-60');
    expect(skipped.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('pend');
    expect(text(codex.container, '[data-fold="runtime-parts"]')).toContain('4 layers · 3 parts · 1 skipped on Codex');
    await codex.unmount();

    const hooks = await pageWith({ name: 'claude-hooks', profile: 'Claude hooks' });
    await openDetails(hooks.container);
    const hook = must(hooks.container.querySelector('[data-runtime-layer="hooks/Format on save"]'), 'hook layer');
    const badges = [...hook.querySelectorAll('[data-tone]')].map(badge => [
      badge.textContent,
      badge.getAttribute('data-tone'),
    ]);
    expect(badges).toEqual([
      ['Claude Code only', 'pend'],
      ['Command not found: fmt-hook', 'warn'],
    ]);
    await hooks.unmount();

    const based = await pageWith({ name: 'claude-agent-work', profile: 'Agent work' });
    await openDetails(based.container);
    expect(text(based.container, '[data-runtime-layer="profile/Default"]')).toContain('Profile · Default');
    expect(text(based.container, '[data-runtime-layer="profile/Default"]')).toContain('Used as a base');
    await based.unmount();
  });

  it('shows no layers when the profile is not on the machine any more', async () => {
    const view = await pageWith({ name: 'claude-lost', profile: 'Vanished' });
    const details = await openDetails(view.container);
    expect(view.container.querySelector('[data-runtime-layers]')).toBeNull();
    expect(details.textContent).toContain('Parts of Vanished');
    expect(details.textContent).toContain('2 parts');
    expect(details.textContent).not.toContain('layers');
    expect(
      must(view.container.querySelector('[data-runtime-profile]'), 'the way to it').getAttribute('href'),
    ).toContain('/profiles/Vanished');
    await view.unmount();
  });

  it('E23: the model set strikes through what this login cannot use and marks the default', async () => {
    const view = await page('codex-default');
    await openDetails(view.container);
    const rows = [...view.container.querySelectorAll('[data-runtime-models] li')];
    expect(rows.map(row => row.textContent)).toEqual(['GPT-6Default', 'Opus 5.5Not available on this login']);
    expect(rows[0]?.querySelector('s')).toBeNull();
    expect(rows[1]?.querySelector('s')?.textContent).toBe('Opus 5.5');
    expect(text(view.container, '[data-runtime-model-note]')).toBe(
      "From the profile Default. Its default, Opus 5.5, isn't available on this login, so this runtime starts on GPT-6, the first one that is.",
    );
    await view.unmount();

    const claude = await page('claude-default');
    await openDetails(claude.container);
    const available = [...claude.container.querySelectorAll('[data-runtime-models] li')].map(row => row.textContent);
    expect(available).toEqual(['Opus 5.5', 'Sonnet 5.5Default']);
    expect(text(claude.container, '[data-runtime-model-note]')).toBe('From the profile Default.');
    await claude.unmount();

    const none = await page('claude-review');
    await openDetails(none.container);
    expect(none.container.querySelector('[data-runtime-models]')).toBeNull();
    expect(text(none.container, '[data-runtime-model-note]')).toBe(
      'No model set in this profile. The harness picks its own default.',
    );
    await none.unmount();
  });

  it('E24: a runtime with a fixed layer shows its locked fixed layer and what it overrides', async () => {
    const view = await page('claude-agent');
    await openDetails(view.container);
    const fixed = must(view.container.querySelector('[data-runtime-fixed-layer]'), 'fixed layer');
    expect(fixed.textContent).toContain('When Ferretry launches Claude · personal 2 it adds a locked layer last.');
    expect(fixed.textContent).toContain('You can’t edit it here.');
    expect(fixed.textContent).toContain('permissions.defaultMode = auto');
    expect(fixed.textContent).toContain('trust prompt = off');
    const overridden = must(view.container.querySelector('[data-runtime-overridden]'), 'overridden');
    expect(overridden.querySelector('s')?.textContent).toBe('permissions.defaultMode = acceptEdits');
    expect(overridden.textContent).toContain('From your Agent settings · Overridden for agents by Ferretry');
    await view.unmount();

    const plain = await page('claude-default');
    await openDetails(plain.container);
    expect(plain.container.querySelector('[data-runtime-fixed-layer]')).toBeNull();
    await plain.unmount();

    const quiet = await pageWith({
      name: 'claude-quiet',
      fixedLayer: { agentPermissions: 'auto', entries: [{ key: 'trust prompt', value: 'off' }], overridden: [] },
    });
    await openDetails(quiet.container);
    expect(quiet.container.querySelector('[data-runtime-fixed-layer]')).not.toBeNull();
    expect(quiet.container.querySelector('[data-runtime-overridden]')).toBeNull();
    await quiet.unmount();
  });

  it('two withheld overridden rows (same shown key) render with no duplicate-key warning', async () => {
    const original = console.error;
    const warnings: string[] = [];
    console.error = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '));
    };
    try {
      const withheld = {
        key: '‹withheld›',
        value: '‹withheld›',
        from: 'Agent settings',
        sentence: 'From your Agent settings · Overridden for agents by Ferretry',
      };
      const view = await pageWith({
        name: 'claude-twin',
        fixedLayer: { agentPermissions: 'auto', entries: [], overridden: [withheld, withheld] },
      });
      await openDetails(view.container);
      expect(view.container.querySelectorAll('[data-runtime-overridden] li')).toHaveLength(2);
      await view.unmount();
    } finally {
      console.error = original;
    }
    expect(warnings.filter(line => line.includes('same key'))).toEqual([]);
  });
});

describe('Launch', () => {
  // GAP(ferrets): no manifest declares the new-ferret page (/new) yet, so the link opens nothing until it exists.
  it.skip('opens the New session form with the runtime picked … pending port: Ferrets new-ferret page', () => {});

  it('is a link to the New session form with the runtime picked, and nothing starts by itself', async () => {
    const calls: Call[] = [];
    const view = await page('claude-default', { calls });
    const launch = must(view.container.querySelector<HTMLAnchorElement>('a[data-runtime-launch]'), 'launch');
    expect(launch.textContent).toBe('Launch Claude · personal');
    expect(launch.getAttribute('href')).toBe('/d/d1/new?agent=claude-default');
    expect(launchHref('d1', 'a b')).toBe('/d/d1/new?agent=a%20b');
    expect(calls.every(call => call.route.startsWith('GET '))).toBe(true);
    await view.unmount();
  });

  it('follows the link inside the app: pushes the address and tells the router, without a reload', async () => {
    const view = await page('claude-default');
    const launch = must(view.container.querySelector<HTMLAnchorElement>('a[data-runtime-launch]'), 'launch');
    const popped: string[] = [];
    const listener = (): void => {
      popped.push(`${window.location.pathname}${window.location.search}`);
    };
    window.addEventListener('popstate', listener);
    try {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      await interact(() => launch.dispatchEvent(click));
      expect(click.defaultPrevented).toBe(true);
      expect(popped).toEqual(['/d/d1/new?agent=claude-default']);
    } finally {
      window.removeEventListener('popstate', listener);
    }
    await view.unmount();
  });

  it('leaves a modified or non-primary click to the browser', async () => {
    const view = await page('claude-default');
    const launch = must(view.container.querySelector<HTMLAnchorElement>('a[data-runtime-launch]'), 'launch');
    const popped: string[] = [];
    const listener = (): void => {
      popped.push('popstate');
    };
    window.addEventListener('popstate', listener);
    try {
      for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
        const click = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
        await interact(() => launch.dispatchEvent(click));
        expect(click.defaultPrevented).toBe(false);
      }
      expect(popped).toEqual([]);
    } finally {
      window.removeEventListener('popstate', listener);
    }
    await view.unmount();
  });

  it('is a disabled button saying why when the runtime cannot launch', async () => {
    const view = await pageWith({
      name: 'claude-work',
      launch: { available: false, reason: 'Sign in to this login first.' },
    });
    const launch = must(view.container.querySelector<HTMLButtonElement>('button[data-runtime-launch]'), 'launch');
    expect(launch.disabled).toBe(true);
    expect(launch.textContent).toBe('Sign in to this login first.');
    expect(view.container.querySelector('a[data-runtime-launch]')).toBeNull();
    await view.unmount();
  });

  it('waits while the machine is offline, even for a runtime that could launch', async () => {
    const view = await page('claude-default', { online: false });
    const launch = must(view.container.querySelector<HTMLButtonElement>('button[data-runtime-launch]'), 'launch');
    expect(launch.disabled).toBe(true);
    expect(launch.textContent).toBe('Waiting for studio-mac');
    await view.unmount();
  });
});

describe('Runtimes tab › Import conversations', () => {
  it('V-0285 links to New ferret with its “Continue a past conversation” section open (the Conversations page is gone), next to Add runtime', async () => {
    const view = await open();
    const link = must(view.container.querySelector<HTMLAnchorElement>('a[data-import-conversations-link]'), 'link');
    expect(link.textContent).toBe('Import conversations');
    expect(link.getAttribute('href')).toBe('/d/d1/new?continue=1');
    expect(link.getAttribute('href')).toBe(conversationsHref('d1'));
    expect(view.container.querySelector('[data-import-conversations-open]')).toBeNull();
    await view.unmount();
  });
});

describe('Runtimes tab › what does not count beside the login', () => {
  it('says it on the runtime’s page, and nothing when everything counts', async () => {
    const beside = { place: 'signed-in', leftOut: ['ANTHROPIC_BASE_URL'], takenOut: [], kept: [] } as const;
    const said = await page('claude-default', { routes: reads([{ ...runtime({ name: 'claude-default' }), beside }]) });
    const line = said.container.querySelector('[data-runtime-page] [data-runtime-beside="claude-default"]');
    expect(line?.textContent).toContain('ANTHROPIC_BASE_URL of this profile is not used');
    await said.unmount();
    const plain = await page('claude-default', { routes: reads([runtime({ name: 'claude-default' })]) });
    expect(plain.container.querySelector('[data-runtime-beside]')).toBeNull();
    await plain.unmount();
  });
});

describe('Runtimes tab › items the provisioner skipped', () => {
  const skippedRuntime = (skipped?: readonly string[]): readonly RuntimeView[] => [
    { ...runtime({ name: 'claude-default' }), ...(skipped === undefined ? {} : { skipped }) },
    ...RUNTIMES.runtimes.slice(1),
  ];

  it('says nothing about a runtime when the daemon names nothing skipped', async () => {
    const view = await open({ routes: reads(skippedRuntime()) });
    expect(view.container.querySelector('[data-runtime-skipped]')).toBeNull();
    await view.unmount();
  });

  it('leaves the line off the list, where nobody decides anything with it', async () => {
    const view = await open({ routes: reads(skippedRuntime(['skills/review', 'commands/ship.md'])) });
    expect(view.container.querySelector('[data-runtime-skipped]')).toBeNull();
    await view.unmount();
  });

  it('shows a quiet line on the runtime’s page that opens a list with the path inside the runtime and a plain reason', async () => {
    const view = await page('claude-default', { routes: reads(skippedRuntime(['skills/review', 'commands/ship.md'])) });
    const line = must(
      view.container.querySelector<HTMLElement>('[data-runtime-page] [data-runtime-skipped="claude-default"]'),
      'line on the page',
    );
    expect(view.container.querySelectorAll('[data-runtime-skipped]').length).toBe(1);
    const toggle = must(line.querySelector<HTMLButtonElement>('button'), 'toggle');
    expect(toggle.textContent).toContain('2 items skipped');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(line.querySelector('ul')).toBeNull();

    await interact(() => toggle.click());

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const items = [...line.querySelectorAll('li')];
    expect(items.map(item => item.querySelector('code')?.textContent)).toEqual(['skills/review', 'commands/ship.md']);
    expect(items[0]?.textContent).toContain('left this as it was');
    expect(view.container.textContent).not.toContain('/home/kirin');
    await view.unmount();
  });

  it('shows the same line on the runtime’s own page', async () => {
    const view = await open({ routes: reads(skippedRuntime(['skills/review'])) });
    window.location.hash = '#machines/studio-mac/runtimes/claude-default';
    await interact(() => window.dispatchEvent(new window.Event('hashchange')));
    const line = must(
      view.container.querySelector<HTMLElement>('[data-runtime-page] [data-runtime-skipped="claude-default"]'),
      'page line',
    );
    expect(line.textContent).toContain('1 item skipped');
    await view.unmount();
  });
});

describe('Add runtime from a link', () => {
  it('opens the add form for the tool the link names, not a runtime page that says it is gone', async () => {
    window.location.hash = '#machines/d1/runtimes/add%3Aclaude-code';
    const view = await open();
    expect(view.container.querySelector('section[data-add-runtime]')).not.toBeNull();
    expect(view.container.querySelector('[data-runtime-missing]')).toBeNull();
    await click(view.container, '[data-page-back]');
    expect(view.container.querySelector('section[data-add-runtime]')).toBeNull();
    expect(window.location.hash).toBe('#machines/studio-mac/runtimes');
    await view.unmount();
  });
});
