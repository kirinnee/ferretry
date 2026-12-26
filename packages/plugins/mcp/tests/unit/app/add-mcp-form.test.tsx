/**
 * mcp#0 / mcp#1 — Add MCP server: the form, its preview, the add, the reload and the sign-in, driven as the dialog mounts
 * it, over a scripted client.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { UnsavedChangesGuard } from '@ferretry/app';
import { interact, type Mounted, must } from '@ferretry/app/testing';
import { AddMcpForm } from '../../../app/views/add-mcp-form.tsx';
import { mcpFlow, scriptedClient, type Call, type Answers } from './mcp-fixtures.ts';
import { click, mountSettled, settle, text, type } from './mcp-view-support.tsx';

const LISTING = 'GET /v1/ferrets/:ferretId/mcp';
const PREVIEW_PROJECT = 'POST /v1/ferrets/:ferretId/mcp/project/preview';
const PREVIEW_LOGIN = 'POST /v1/ferrets/:ferretId/mcp/login/preview';
const ADD_PROJECT = 'POST /v1/ferrets/:ferretId/mcp/project';
const ADD_LOGIN = 'POST /v1/ferrets/:ferretId/mcp/login';
const RESTART = 'POST /v1/restarts';
const START = 'POST /v1/mcp/auth/:component';
const ETAG = 'a'.repeat(64);

const listing = { project: { path: '/w/.mcp.json', etag: null, servers: [] } };
const projectPreview = (over = {}) => ({
  scope: 'project',
  path: '.mcp.json',
  etag: ETAG,
  replaces: false,
  diff: [
    { kind: 'context', text: '{' },
    { kind: 'add', text: '"sentry": {}' },
    { kind: 'remove', text: '"old": {}' },
  ],
  ...over,
});
const loginPreview = (over = {}) => ({
  scope: 'login',
  runtime: 'marin',
  profile: 'default',
  replaces: false,
  ferrets: 1,
  ...over,
});
const projectAdded = { scope: 'project', name: 'sentry', path: '/w/.mcp.json', etag: ETAG };
const loginAdded = { scope: 'login', name: 'sentry', runtime: 'marin', profile: 'default' };

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms));
  await settle();
};

/** Reload this ferret as the person does with the default choice: press it, then confirm the interruption. */
const reload = async (root: HTMLElement): Promise<void> => {
  await click(root, '[data-add-mcp-reload]');
  if (root.querySelector('[data-add-mcp-reload-confirm]') !== null) await click(root, '[data-add-mcp-reload-confirm]');
};

/**
 * The per-ferret scopes are asked for explicitly (the form's own default is Every ferret, tested below): the project one,
 * or the login one when the listing says there is no project file.
 */
const open = async (answers: Answers, over: Record<string, unknown> = {}) => {
  const calls: Call[] = [];
  const closed: string[] = [];
  const client = scriptedClient({ [LISTING]: listing, ...answers }, calls);
  mounted = await mountSettled(
    <AddMcpForm
      agentName="Marin"
      client={client}
      ferretId="f1"
      host={{ close: () => closed.push('closed') }}
      origin="https://pwa.example.test"
      initialScope={(answers[LISTING] as { project?: unknown } | undefined)?.project === null ? 'login' : 'project'}
      previewDebounceMs={0}
      {...over}
    />,
  );
  return { root: mounted.container, calls, closed };
};

const fillCommand = async (root: HTMLElement, name = 'sentry'): Promise<void> => {
  await type(root, 'input[placeholder="sentry"]', name);
  await type(root, 'input[placeholder="npx -y @sentry/mcp-server"]', 'npx -y @sentry/mcp-server');
  await wait(5);
};
const submit = async (root: HTMLElement): Promise<void> => click(root, '[data-action-submit]');

describe('mcp#0 Add MCP server — an address already added, but for the last /', () => {
  const stored = (url: string) => ({
    servers: [
      {
        name: 'docs',
        etag: ETAG,
        url,
        env: [],
        headers: [],
        everywhere: true,
        profiles: [],
        pinned: false,
      },
      {
        name: 'lint',
        etag: ETAG,
        command: 'npx',
        args: [],
        env: [],
        headers: [],
        everywhere: false,
        profiles: [],
        pinned: false,
      },
    ],
    profiles: [],
    runtimes: true,
  });
  const openUrl = async (answers: Answers, url: string) => {
    const calls: Call[] = [];
    const client = scriptedClient(
      { 'GET /v1/mcp/stored': stored('https://docs.example.test/mcp/'), ...answers },
      calls,
    );
    mounted = await mountSettled(
      <AddMcpForm client={client} host={{ close: () => undefined }} previewDebounceMs={0} />,
    );
    const root = mounted.container;
    await click(root, 'input[type="radio"][value="url"]');
    await type(root, 'input[placeholder="sentry"]', 'docs-too');
    await type(root, 'input[placeholder="https://mcp.sentry.dev/mcp"]', url);
    await wait(5);
    return root;
  };

  it('says so in one line and asks to go on', async () => {
    const root = await openUrl({}, 'https://docs.example.test/mcp');
    expect(text(root, '[data-add-mcp-slash-twin]')).toBe('You already have this address with a / at the end.');
    expect(text(root, '[data-action-submit]')).toBe('Add anyway');
  });

  it('says nothing for the same address, or another one', async () => {
    const same = await openUrl({}, 'https://docs.example.test/mcp/');
    expect(same.querySelector('[data-add-mcp-slash-twin]')).toBeNull();
    expect(text(same, '[data-action-submit]')).toBe('Add server');
    await type(same, 'input[placeholder="https://mcp.sentry.dev/mcp"]', 'https://other.example.test/mcp');
    expect(same.querySelector('[data-add-mcp-slash-twin]')).toBeNull();
  });
});

describe('mcp#0 Add MCP server — project scope', () => {
  it('names the registered project the daemon says owns the file (the folder is the fallback, asserted below)', async () => {
    const { root } = await open({
      [LISTING]: { project: { path: '/w/.mcp.json', name: 'Ferretry app', etag: null, servers: [] } },
    });
    expect(root.textContent).toContain('Writes .mcp.json in Ferretry app;');
    expect(root.textContent).not.toContain('in w;');
  });

  it('previews the repo change as a diff, adds with the previewed etag, then reloads this ferret', async () => {
    const { root, calls, closed } = await open({
      [PREVIEW_PROJECT]: projectPreview({ etag: null }),
      [ADD_PROJECT]: projectAdded,
      [RESTART]: { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] },
    });
    expect(calls.find(call => call.route === LISTING)).toEqual(
      expect.objectContaining({ route: LISTING, params: { ferretId: 'f1' }, body: undefined }),
    );
    expect(root.textContent).toContain('Writes .mcp.json in w;');
    await fillCommand(root);
    expect(text(root, '[data-add-mcp-preview="project"]')).toContain('new file');
    expect([...root.querySelectorAll('.fy-diff__line')].map(line => line.textContent)).toEqual([
      '  {',
      '+ "sentry": {}',
      '- "old": {}',
    ]);
    await submit(root);
    expect(calls.find(call => call.route === ADD_PROJECT)?.body).toEqual({
      name: 'sentry',
      server: { transport: 'command', command: 'npx', args: ['-y', '@sentry/mcp-server'], env: {} },
      etag: null,
    });
    expect(text(root, '[data-add-mcp-added="project"]')).toContain('/w/.mcp.json');
    expect(root.textContent).toContain('Marin picks it up after a reload');
    expect(root.textContent).toContain('Claude Code asks once to trust');
    await reload(root);
    expect(calls.find(call => call.route === RESTART)?.body).toEqual({ scope: 'ids', ids: ['f1'], when: 'now' });
    expect(calls.find(call => call.route === RESTART)?.headers?.['x-fy-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(closed).toEqual(['closed']);
  });

  it('leaving asks while any field holds words, and no longer once the server is added', async () => {
    mounted = await mountSettled(
      <UnsavedChangesGuard>
        <AddMcpForm
          client={scriptedClient(
            { [LISTING]: listing, [PREVIEW_PROJECT]: projectPreview(), [ADD_PROJECT]: projectAdded },
            [],
          )}
          ferretId="f1"
          host={{ close: () => undefined }}
          initialScope="project"
          previewDebounceMs={0}
        />
      </UnsavedChangesGuard>,
    );
    const root = mounted.container;
    // The browser's own question on leaving: the guard cancels the event only while a form holds unsaved words.
    const asks = (): boolean => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(asks()).toBe(false);
    await type(root, 'textarea', 'LEVEL=info');
    expect(asks()).toBe(true);
    await type(root, 'textarea', '');
    expect(asks()).toBe(false);
    await fillCommand(root);
    expect(asks()).toBe(true);
    await submit(root);
    expect(root.querySelector('[data-add-mcp]')).toBeNull();
    expect(asks()).toBe(false);
  });

  it('says whether the preview replaces a server or adds one', async () => {
    const { root } = await open({ [PREVIEW_PROJECT]: projectPreview({ replaces: true }) });
    await fillCommand(root);
    expect(text(root, '[data-add-mcp-preview="project"]')).toContain('replaces 1 server');
    await type(root, 'input[placeholder="sentry"]', 'other');
    expect(root.querySelector('[data-add-mcp-preview]')).not.toBeNull();
  });

  it('says +1 server for an existing file', async () => {
    const { root } = await open({ [PREVIEW_PROJECT]: projectPreview({ replaces: false, etag: ETAG }) });
    await fillCommand(root);
    expect(text(root, '[data-add-mcp-preview="project"]')).toContain('+1 server');
  });

  it('shows the person’s mistake as they type, and a failed preview in the daemon’s words', async () => {
    const { root } = await open({
      [PREVIEW_PROJECT]: new Error('boom'),
    });
    await type(root, 'input[placeholder="sentry"]', '-bad');
    expect(text(root, '[data-add-mcp-refusal]')).toContain('Name: use letters');
    await fillCommand(root, 'sentry');
    expect(root.querySelector('[data-add-mcp-refusal]')).toBeNull();
    expect(text(root, '[data-add-mcp-preview-failed]')).toContain('This machine didn’t answer');
    expect(root.querySelector<HTMLButtonElement>('[data-action-submit]')?.disabled).toBe(true);
  });

  it('shows a refused add and stays on the form', async () => {
    const { root } = await open({ [PREVIEW_PROJECT]: projectPreview(), [ADD_PROJECT]: new Error('nope') });
    await fillCommand(root);
    await submit(root);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('This machine didn’t answer');
    expect(root.querySelector('[data-add-mcp-added]')).toBeNull();
  });

  it('does nothing when submitted without a fresh preview', async () => {
    const { root, calls } = await open({ [PREVIEW_PROJECT]: projectPreview() });
    const form = must(root.querySelector('form'), 'form');
    await settle();
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(calls.some(call => call.route === ADD_PROJECT)).toBe(false);
  });

  it('shows a url server and the project sign-in note', async () => {
    const { root } = await open({});
    await click(root, '.fy-segmented__option input[value="url"]');
    expect(root.textContent).toContain('sign in from Info › Context › MCP once it is added');
    await type(root, 'input[placeholder="https://mcp.sentry.dev/mcp"]', 'https://mcp.example.test/mcp');
    await click(root, '.fy-segmented__option input[value="command"]');
    expect(root.querySelector('textarea')?.getAttribute('placeholder')).toContain('SENTRY_TOKEN=$' + '{SENTRY_TOKEN}');
  });
});

describe('mcp#0 Add MCP server — login scope', () => {
  it('goes to the login when the project cannot be written, and says why', async () => {
    const { root } = await open(
      {
        [LISTING]: { project: null, projectUnavailable: 'This ferret has no git project.' },
        [PREVIEW_LOGIN]: loginPreview({ ferrets: 3, replaces: true }),
        [ADD_LOGIN]: loginAdded,
      },
      { login: 'marin' },
    );
    expect(text(root, '[data-choice="project"]')).toContain('This ferret has no git project.');
    expect(root.querySelector<HTMLInputElement>('[data-choice="project"] input')?.disabled).toBe(true);
    expect(text(root, '[data-choice="login"]')).toContain('marin');
    expect(root.textContent).toContain('secret:NAME');
    await fillCommand(root);
    expect(text(root, '[data-add-mcp-preview="login"]')).toContain('Replaces the server in profile default');
    expect(text(root, '[data-add-mcp-preview="login"]')).toContain('3 ferrets run on it');
    await submit(root);
    expect(text(root, '[data-add-mcp-added="login"]')).toContain('login marin');
    expect(root.textContent).toContain('Other ferrets on this login get it on their next start.');
    await click(root, '.fy-action-form__foot button:first-child');
  });

  it('reads an unreadable listing as “project unavailable” and still lets the login be chosen', async () => {
    const { root } = await open({ [LISTING]: new Error('down'), [PREVIEW_LOGIN]: loginPreview() });
    expect(text(root, '[data-choice="project"]')).toContain('could not read this ferret’s project');
    await click(root, '[data-choice="login"] input');
    await fillCommand(root);
    expect(text(root, '[data-add-mcp-preview="login"]')).toContain('Adds the server');
  });

  it('adds a url server that signs in through Ferretry, then opens the sign-in', async () => {
    const { root, calls } = await open({
      [LISTING]: { project: null },
      [PREVIEW_LOGIN]: loginPreview(),
      [ADD_LOGIN]: loginAdded,
      [START]: mcpFlow({ component: 'sentry', expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    });
    await click(root, '.fy-segmented__option input[value="url"]');
    await type(root, 'input[placeholder="sentry"]', 'sentry');
    await type(root, 'input[placeholder="https://mcp.sentry.dev/mcp"]', 'https://mcp.example.test/mcp');
    await click(root, '.fy-action-form__check input');
    await wait(5);
    await submit(root);
    await click(root, '[data-add-mcp-sign-in]');
    expect(calls.find(call => call.route === START)?.params).toEqual({ component: 'sentry' });
    expect(document.body.querySelector('[data-mcp-sign-in="waiting"]')).not.toBeNull();
    await click(document.body, '[data-mcp-sign-in-cancel]');
  });

  it('says why a sign-in could not start and why a reload failed', async () => {
    const { root } = await open({
      [LISTING]: { project: null },
      [PREVIEW_LOGIN]: loginPreview(),
      [ADD_LOGIN]: loginAdded,
      [START]: new Error('no'),
      [RESTART]: new Error('no'),
    });
    await click(root, '.fy-segmented__option input[value="url"]');
    await type(root, 'input[placeholder="sentry"]', 'sentry');
    await type(root, 'input[placeholder="https://mcp.sentry.dev/mcp"]', 'https://mcp.example.test/mcp');
    await click(root, '.fy-action-form__check input');
    await wait(5);
    await submit(root);
    await click(root, '[data-add-mcp-sign-in]');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('This machine didn’t answer');
    await reload(root);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('This machine didn’t answer');
  });

  it('closes on Later without reloading', async () => {
    const { root, calls, closed } = await open({
      [LISTING]: { project: null },
      [PREVIEW_LOGIN]: loginPreview(),
      [ADD_LOGIN]: loginAdded,
    });
    await fillCommand(root);
    await submit(root);
    await click(root, '.fy-action-form__foot button');
    expect(closed).toEqual(['closed']);
    expect(calls.some(call => call.route === RESTART)).toBe(false);
  });

  it('starts on the login when asked to', async () => {
    const { root } = await open({}, { initialScope: 'login' });
    expect(root.querySelector<HTMLInputElement>('[data-choice="login"] input')?.checked).toBe(true);
  });
});

describe('mcp#0 Add MCP server — scope switching', () => {
  it('goes back to the project after choosing the login, and ignores a listing that fails after the form closed', async () => {
    const { root } = await open({});
    await click(root, '[data-choice="login"] input');
    expect(root.querySelector<HTMLInputElement>('[data-choice="login"] input')?.checked).toBe(true);
    await click(root, '[data-choice="project"] input');
    expect(root.querySelector<HTMLInputElement>('[data-choice="project"] input')?.checked).toBe(true);
    await mounted?.unmount();
    mounted = undefined;

    let fail: (reason: Error) => void = () => undefined;
    const late = new Promise((_resolve, reject) => {
      fail = reject;
    });
    const client = scriptedClient({ [LISTING]: late });
    mounted = await mountSettled(
      <AddMcpForm agentName="Marin" client={client} ferretId="f1" host={{ close: () => undefined }} />,
    );
    await mounted.unmount();
    mounted = undefined;
    fail(new Error('too late'));
    await settle();
  });
});

describe('mcp#1 the owner chooses to restart now or when each ferret is idle (^A525, input 166)', () => {
  const none = { restarted: [], queued: [], skipped: [], failed: [] };
  const added = async () => {
    const made = await open({
      [PREVIEW_PROJECT]: projectPreview(),
      [ADD_PROJECT]: projectAdded,
      [RESTART]: { ...none, restarted: [{ id: 'f1' }] },
    });
    await fillCommand(made.root);
    await submit(made.root);
    return made;
  };
  const FERRETS = 'GET /v1/ferrets';
  const restartBody = (calls: Call[]) => calls.find(call => call.route === RESTART)?.body;

  it('offers both, with now ticked as v4 restarted at once, and says what each does', async () => {
    const { root } = await added();
    const choice = root.querySelector('[data-add-mcp-when]');
    expect(choice?.textContent).toContain('Restart now');
    expect(choice?.textContent).toContain('interrupted');
    expect(choice?.textContent).toContain('When each ferret is idle');
    expect(choice?.textContent).toContain('Nothing is interrupted');
    expect(root.querySelector<HTMLInputElement>('input[value="now"]')?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('input[value="idle"]')?.checked).toBe(false);
  });

  it('asks before restarting now, says it interrupts the turn, sends nothing until it is confirmed, and Back asks nothing', async () => {
    const { root, calls, closed } = await added();
    await click(root, '[data-add-mcp-reload]');
    expect(text(root, '[data-add-mcp-confirm]')).toContain('Restart Marin now?');
    expect(text(root, '[data-add-mcp-confirm]')).toContain('current turn interrupted');
    expect(restartBody(calls)).toBeUndefined();
    await click(root, 'button:not([data-add-mcp-reload-confirm])');
    expect(root.querySelector('[data-add-mcp-confirm]')).toBeNull();
    expect(restartBody(calls)).toBeUndefined();
    await click(root, '[data-add-mcp-reload]');
    await click(root, '[data-add-mcp-reload-confirm]');
    expect(restartBody(calls)).toEqual({ scope: 'ids', ids: ['f1'], when: 'now' });
    expect(closed).toEqual(['closed']);
  });

  it('names how many other ferrets the confirmation restarts', async () => {
    const made = await open(
      {
        [LISTING]: { project: null },
        [PREVIEW_LOGIN]: loginPreview({ ferrets: 3 }),
        [ADD_LOGIN]: loginAdded,
        [FERRETS]: [
          { id: 'f1', name: 'Marin', runtime: 'marin', state: 'idle', harness: 'claude-code', folder: '/w' },
          { id: 'f2', name: 'Two', runtime: 'marin', state: 'working', harness: 'claude-code', folder: '/w' },
        ],
        [RESTART]: { ...none, restarted: [{ id: 'f1' }, { id: 'f2' }] },
      },
      { login: 'marin' },
    );
    await fillCommand(made.root);
    await submit(made.root);
    await click(made.root, '.fy-action-form__check input');
    await click(made.root, '[data-add-mcp-reload]');
    expect(text(made.root, '[data-add-mcp-confirm]')).toContain('Restart Marin and 1 other ferret now?');
  });

  it('when idle: no question, and the request says idle', async () => {
    const { root, calls } = await added();
    await click(root, 'input[value="idle"]');
    await click(root, '[data-add-mcp-reload]');
    expect(root.querySelector('[data-add-mcp-confirm]')).toBeNull();
    expect(restartBody(calls)).toEqual({ scope: 'ids', ids: ['f1'], when: 'idle' });
  });

  it('the choice goes once the answer is queued', async () => {
    const made = await open({
      [PREVIEW_PROJECT]: projectPreview(),
      [ADD_PROJECT]: projectAdded,
      [RESTART]: { ...none, queued: [{ id: 'f1', name: 'Marin', reason: 'mid-turn' }] },
    });
    await fillCommand(made.root);
    await submit(made.root);
    await click(made.root, 'input[value="idle"]');
    await click(made.root, '[data-add-mcp-reload]');
    expect(made.root.querySelector('[data-add-mcp-when]')).toBeNull();
    expect(text(made.root, '[data-add-mcp-queued]')).toContain('next idle moment');
  });
});

describe('mcp#1 Reload this ferret says what the restart did', () => {
  const none = { restarted: [], queued: [], skipped: [], failed: [] };

  const added = async (restart: unknown) => {
    const made = await open({
      [PREVIEW_PROJECT]: projectPreview(),
      [ADD_PROJECT]: projectAdded,
      [RESTART]: restart,
    });
    await fillCommand(made.root);
    await submit(made.root);
    await reload(made.root);
    return made;
  };

  it('a restart nobody reported is not a success: the dialog stays open and says so', async () => {
    const { root, closed } = await added(none);
    expect(closed).toEqual([]);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('did not say whether Marin reloaded');
  });

  it('a queued restart says it reloads at its next idle moment, and does not close or offer a second reload', async () => {
    const { root, closed } = await added({ ...none, queued: [{ id: 'f1', reason: 'mid-turn' }] });
    expect(closed).toEqual([]);
    expect(text(root, '[data-add-mcp-queued]')).toBe(
      'Marin reloads at its next idle moment (it is working on a turn).',
    );
    expect(root.querySelector('[data-add-mcp-reload]')).toBeNull();
    await click(root, '.fy-action-form__foot button');
    expect(closed).toEqual(['closed']);
  });

  it('a skipped restart is a failure in words, and the dialog stays open', async () => {
    const { root, closed } = await added({ ...none, skipped: [{ id: 'f1', reason: 'not-running' }] });
    expect(closed).toEqual([]);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Marin was not reloaded: it is not running.');
    expect(root.querySelector('[data-add-mcp-reload]')).not.toBeNull();
  });

  it('a failed restart is a failure with the daemon’s reason, and the dialog stays open', async () => {
    const { root, closed } = await added({ ...none, failed: [{ id: 'f1', reason: 'the pane did not answer' }] });
    expect(closed).toEqual([]);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'Marin could not be reloaded: the pane did not answer',
    );
  });
});

describe('mcp#1 Also reload the other ferrets on this login', () => {
  const FERRETS = 'GET /v1/ferrets';
  const row = (id: string, runtime: string | undefined, state: string) => ({
    id,
    name: `Ferret ${id}`,
    runtime,
    state,
    harness: 'claude-code',
    folder: '/w',
  });
  const everyone = [
    row('f1', 'marin', 'idle'),
    row('f2', 'marin', 'working'),
    row('f3', 'marin', 'starting'),
    row('f4', 'marin', 'stopped'),
    row('f5', 'other', 'idle'),
    row('f6', undefined, 'idle'),
  ];
  const none = { restarted: [], queued: [], skipped: [], failed: [] };

  const addedOnLogin = async (
    restart: unknown,
    ferrets: unknown = everyone,
    preview = loginPreview({ ferrets: 4 }),
  ) => {
    const made = await open(
      {
        [LISTING]: { project: null },
        [PREVIEW_LOGIN]: preview,
        [ADD_LOGIN]: loginAdded,
        [FERRETS]: ferrets,
        [RESTART]: restart,
      },
      { login: 'marin' },
    );
    await fillCommand(made.root);
    await submit(made.root);
    return made;
  };
  const label = (root: HTMLElement): string | null => root.querySelector('.fy-action-form__check')?.textContent ?? null;

  it('mcp#1 offers the live ferrets on the same runtime, not this one, not a stopped one, not another runtime', async () => {
    const { root } = await addedOnLogin(none);
    expect(label(root)).toBe('Also reload the other 2 ferrets on this login');
  });

  it('mcp#1 says “ferret” for one other, and offers nothing when the preview says only this ferret runs there', async () => {
    const one = await addedOnLogin(none, [row('f1', 'marin', 'idle'), row('f2', 'marin', 'idle')]);
    expect(label(one.root)).toBe('Also reload the other 1 ferret on this login');
    await mounted?.unmount();
    mounted = undefined;
    const alone = await addedOnLogin(none, everyone, loginPreview({ ferrets: 1 }));
    expect(label(alone.root)).toBeNull();
    expect(alone.calls.some(call => call.route === FERRETS)).toBe(false);
  });

  it('mcp#1 offers nothing for a project add, and nothing when the list cannot be read', async () => {
    const project = await open({
      [PREVIEW_PROJECT]: projectPreview(),
      [ADD_PROJECT]: projectAdded,
    });
    await fillCommand(project.root);
    await submit(project.root);
    expect(label(project.root)).toBeNull();
    expect(project.calls.some(call => call.route === FERRETS)).toBe(false);
    await mounted?.unmount();
    mounted = undefined;
    const unreadable = await addedOnLogin(none, new Error('down'));
    expect(label(unreadable.root)).toBeNull();
  });

  it('mcp#1 reloads only this ferret until the box is ticked, then sends this ferret and the others by id', async () => {
    const restart = { ...none, restarted: [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }] };
    const plain = await addedOnLogin(restart);
    await reload(plain.root);
    expect(plain.calls.find(call => call.route === RESTART)?.body).toEqual({ scope: 'ids', ids: ['f1'], when: 'now' });
    await mounted?.unmount();
    mounted = undefined;

    const all = await addedOnLogin(restart);
    await click(all.root, '.fy-action-form__check input');
    await reload(all.root);
    expect(all.calls.find(call => call.route === RESTART)?.body).toEqual({
      scope: 'ids',
      ids: ['f1', 'f2', 'f3'],
      when: 'now',
    });
    expect(all.closed).toEqual(['closed']);
  });

  it('mcp#1 never claims more than restarted holds: waiting and failed ferrets are counted and the dialog stays', async () => {
    const { root, closed } = await addedOnLogin({
      restarted: [{ id: 'f1' }, { id: 'f2' }],
      queued: [{ id: 'f3', reason: 'mid-turn' }],
      skipped: [],
      failed: [],
    });
    await click(root, '.fy-action-form__check input');
    await reload(root);
    expect(closed).toEqual([]);
    expect(text(root, '[data-add-mcp-queued]')).toBe(
      'Marin reloaded. Other ferrets: 1 reloaded, 1 waits for its next idle moment.',
    );
    expect(root.querySelector('[data-add-mcp-reload]')).toBeNull();
    expect(root.querySelector('.fy-action-form__check')).toBeNull();
  });

  it('mcp#1 when this ferret fails the others are still reported, and Reload stays for another try', async () => {
    const { root, closed } = await addedOnLogin({
      restarted: [{ id: 'f2' }, { id: 'f3' }],
      queued: [],
      skipped: [],
      failed: [{ id: 'f1', reason: 'the pane did not answer' }],
    });
    await click(root, '.fy-action-form__check input');
    await reload(root);
    expect(closed).toEqual([]);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(
      'could not be reloaded: the pane did not answer. Other ferrets: 2 reloaded.',
    );
    expect(root.querySelector('[data-add-mcp-reload]')).not.toBeNull();
  });

  it('mcp#1 a retry after this ferret failed does not restart the others again', async () => {
    const { root, calls } = await addedOnLogin({
      restarted: [{ id: 'f2' }, { id: 'f3' }],
      queued: [],
      skipped: [],
      failed: [{ id: 'f1', reason: 'the pane did not answer' }],
    });
    await click(root, '.fy-action-form__check input');
    await reload(root);
    expect(root.querySelector('.fy-action-form__check')).toBeNull();
    await reload(root);
    const bodies = calls.filter(call => call.route === RESTART).map(call => call.body);
    expect(bodies).toEqual([
      { scope: 'ids', ids: ['f1', 'f2', 'f3'], when: 'now' },
      { scope: 'ids', ids: ['f1'], when: 'now' },
    ]);
  });

  it('mcp#1 a retry still sends an other ferret that was not reloaded or queued', async () => {
    const { root, calls } = await addedOnLogin({
      restarted: [{ id: 'f2' }],
      queued: [],
      skipped: [],
      failed: [
        { id: 'f1', reason: 'the pane did not answer' },
        { id: 'f3', reason: 'no answer' },
      ],
    });
    await click(root, '.fy-action-form__check input');
    await reload(root);
    expect(label(root)).toBe('Also reload the other 1 ferret on this login');
    await reload(root);
    expect(calls.filter(call => call.route === RESTART).map(call => call.body)[1]).toEqual({
      scope: 'ids',
      ids: ['f1', 'f3'],
      when: 'now',
    });
  });
});

const PREVIEW_MACHINE = 'POST /v1/mcp/servers/preview';
const ADD_MACHINE = 'POST /v1/mcp/servers';
const machinePreview = (over = {}) => ({ scope: 'machine', replaces: false, ferrets: 3, oauth: false, ...over });
const machineAdded = (over = {}) => ({ scope: 'machine', name: 'mobbin', oauth: false, ...over });
const GRANTS = 'GET /v1/grants';
const grants = (configure: boolean, configureRefusal: string) => ({
  capabilities: [{ capability: 'fleet', configure, configureRefusal }],
});
const GRANTS_OPEN = grants(true, 'granted');
const URL_PLACEHOLDER = 'input[placeholder="https://mcp.sentry.dev/mcp"]';

/** The form as the app mounts it by default: no initial scope, so it starts on Every ferret. */
const openDefault = async (answers: Answers, over: Record<string, unknown> = {}) => {
  const calls: Call[] = [];
  const closed: string[] = [];
  const client = scriptedClient({ [LISTING]: listing, ...answers }, calls);
  mounted = await mountSettled(
    <AddMcpForm
      agentName="Marin"
      client={client}
      ferretId="f1"
      host={{ close: () => closed.push('closed') }}
      origin="https://pwa.example.test"
      previewDebounceMs={0}
      {...over}
    />,
  );
  return { root: mounted.container, calls, closed };
};

const fillUrl = async (root: HTMLElement, name = 'mobbin'): Promise<void> => {
  await click(root, '.fy-segmented__option input[value="url"]');
  await type(root, 'input[placeholder="sentry"]', name);
  await type(root, URL_PLACEHOLDER, 'https://mcp.example.test/mcp');
  await wait(5);
};

describe('mcp#2 Add MCP server — Every ferret', () => {
  it('starts on Every ferret, with This login and This project as the other choices', async () => {
    const { root } = await openDefault({});
    expect(root.querySelector<HTMLInputElement>('[data-choice="machine"] input')?.checked).toBe(true);
    expect(text(root, '[data-choice="machine"]')).toContain('Every ferret');
    expect(root.querySelector('[data-choice="login"]')).not.toBeNull();
    expect(root.querySelector('[data-choice="project"]')).not.toBeNull();
    expect(root.querySelector('.fy-action-form__check')).toBeNull();
  });

  it('previews and adds through the machine routes only: no profile, no project file, no .mcp.json', async () => {
    const { root, calls } = await openDefault({
      [PREVIEW_MACHINE]: machinePreview({ replaces: true }),
      [ADD_MACHINE]: machineAdded({ name: 'sentry' }),
    });
    await fillCommand(root);
    expect(text(root, '[data-add-mcp-preview="machine"]')).toContain('Replaces the server for every ferret');
    expect(text(root, '[data-add-mcp-preview="machine"]')).toContain('3 ferrets');
    await submit(root);
    expect(calls.find(call => call.route === ADD_MACHINE)?.body).toEqual({
      name: 'sentry',
      server: { transport: 'command', command: 'npx', args: ['-y', '@sentry/mcp-server'], env: {} },
    });
    expect(text(root, '[data-add-mcp-added="machine"]')).toContain('for every ferret');
    const routes = calls.map(call => call.route);
    for (const route of [PREVIEW_PROJECT, PREVIEW_LOGIN, ADD_PROJECT, ADD_LOGIN]) expect(routes).not.toContain(route);
  });

  it('says the server signs in, with no tick box, and opens the sign-in straight after Add', async () => {
    const { root, calls } = await openDefault({
      [PREVIEW_MACHINE]: machinePreview({ oauth: true }),
      [ADD_MACHINE]: machineAdded({ oauth: true }),
      [START]: mcpFlow({ component: 'mobbin', expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    });
    await fillUrl(root);
    expect(root.querySelector('.fy-action-form__check')).toBeNull();
    expect(text(root, '[data-add-mcp-preview="machine"]')).toContain('This server signs in — you’ll sign in next.');
    // The sign-in has not been asked for before Add.
    expect(calls.some(call => call.route === START)).toBe(false);
    await submit(root);
    await settle();
    const start = calls.find(call => call.route === START);
    expect(start?.params).toEqual({ component: 'mobbin' });
    expect(start?.body).toEqual({ redirectUri: 'https://pwa.example.test/oauth/mcp-callback' });
    expect(document.body.querySelector('[data-mcp-sign-in="waiting"]')).not.toBeNull();
    expect(root.textContent).toContain('once you have signed in');
    // Nothing reaches a ferret before the sign-in, so there is nothing to reload yet.
    expect(root.querySelector('[data-add-mcp-reload]')).toBeNull();
    expect(root.querySelector('[data-add-mcp-when]')).toBeNull();
    await click(document.body, '[data-mcp-sign-in-cancel]');
  });

  it('does not open a sign-in for a server that does not ask for one', async () => {
    const { root, calls } = await openDefault({
      [PREVIEW_MACHINE]: machinePreview(),
      [ADD_MACHINE]: machineAdded({ name: 'docs' }),
    });
    await fillUrl(root, 'docs');
    await submit(root);
    await settle();
    expect(calls.some(call => call.route === START)).toBe(false);
    expect(root.querySelector('[data-add-mcp-sign-in]')).toBeNull();
  });

  it('says so, in the preview and after the add, when the address could not be looked at', async () => {
    const note = 'Ferretry could not reach this address to see whether it signs in, so it is added as typed.';
    const { root } = await openDefault({
      [PREVIEW_MACHINE]: machinePreview({ note }),
      [ADD_MACHINE]: machineAdded({ note }),
    });
    await fillUrl(root);
    expect(text(root, '[data-add-mcp-preview-note]')).toContain('could not reach this address');
    await submit(root);
    expect(text(root, '[data-add-mcp-added-note]')).toContain('could not reach this address');
  });

  it('when the project cannot be written the default scope stays Every ferret', async () => {
    const { root } = await openDefault({ [LISTING]: { project: null, projectUnavailable: 'No git project.' } });
    expect(root.querySelector<HTMLInputElement>('[data-choice="machine"] input')?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[data-choice="project"] input')?.disabled).toBe(true);
  });

  it('opened without a ferret (Settings): Every ferret only, no listing read, no reload, just Done', async () => {
    const calls: Call[] = [];
    const closed: string[] = [];
    const client = scriptedClient(
      { [PREVIEW_MACHINE]: machinePreview(), [ADD_MACHINE]: machineAdded({ name: 'docs' }) },
      calls,
    );
    mounted = await mountSettled(
      <AddMcpForm client={client} host={{ close: () => closed.push('closed') }} previewDebounceMs={0} />,
    );
    const root = mounted.container;
    expect(root.querySelector('[data-choice]')).toBeNull();
    await fillUrl(root, 'docs');
    await submit(root);
    expect(calls.some(call => call.route === LISTING)).toBe(false);
    expect(text(root, '[data-add-mcp-added="machine"]')).toContain('Every ferret get it on their next start.');
    expect(root.querySelector('[data-add-mcp-reload]')).toBeNull();
    expect(root.querySelector('[data-add-mcp-when]')).toBeNull();
    await click(root, '.fy-action-form__foot button');
    expect(closed).toEqual(['closed']);
  });

  it('warns on This project when the address asks for a sign-in, and not when it does not', async () => {
    const asks = await openDefault(
      { [GRANTS]: GRANTS_OPEN, [PREVIEW_MACHINE]: machinePreview({ oauth: true }) },
      { initialScope: 'project' },
    );
    await fillUrl(asks.root);
    expect(text(asks.root, '[data-add-mcp-project-signs-in]')).toContain(
      'A project server makes Claude ask and sign in itself',
    );
    await mounted?.unmount();
    mounted = undefined;
    const quiet = await openDefault(
      { [GRANTS]: GRANTS_OPEN, [PREVIEW_MACHINE]: machinePreview({ oauth: false }) },
      { initialScope: 'project' },
    );
    await fillUrl(quiet.root);
    expect(quiet.root.querySelector('[data-add-mcp-project-signs-in]')).toBeNull();
  });

  it.each([
    ['locked (the passkey is not confirmed)', grants(false, 'step-up-required')],
    ['refused (no configure grant)', grants(false, 'device-not-granted')],
    ['unreadable', new Error('no grants')],
  ])('typing a URL on This project with configure %s makes no machine preview call', async (_name, answer) => {
    const { root, calls } = await openDefault(
      { [GRANTS]: answer, [PREVIEW_MACHINE]: machinePreview({ oauth: true }), [PREVIEW_PROJECT]: projectPreview() },
      { initialScope: 'project' },
    );
    await fillUrl(root);
    await wait(10);
    expect(calls.some(call => call.route === PREVIEW_MACHINE)).toBe(false);
    expect(root.querySelector('[data-add-mcp-project-signs-in]')).toBeNull();
    // The project preview and add are untouched.
    expect(root.querySelector<HTMLButtonElement>('[data-action-submit]')?.disabled).toBe(false);
  });

  it('a failed look on This project says nothing and never blocks the project add', async () => {
    const { root } = await openDefault(
      { [GRANTS]: GRANTS_OPEN, [PREVIEW_MACHINE]: new Error('down'), [PREVIEW_PROJECT]: projectPreview() },
      { initialScope: 'project' },
    );
    await fillUrl(root);
    expect(root.querySelector('[data-add-mcp-project-signs-in]')).toBeNull();
    expect(root.querySelector<HTMLButtonElement>('[data-action-submit]')?.disabled).toBe(false);
  });
});

for (const fail of [false, true]) {
  it(`marks Add busy, sends once and clears on ${fail ? 'refusal' : 'success'}`, async () => {
    let release!: () => void;
    const { root, calls } = await open({
      [PREVIEW_PROJECT]: projectPreview(),
      [ADD_PROJECT]: async () => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        if (fail) throw new Error('Add refused');
        return projectAdded;
      },
    });
    await fillCommand(root);
    await interact(() => {
      const form = must(root.querySelector('form[data-add-mcp]'), 'add form');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(calls.filter(call => call.route === ADD_PROJECT)).toHaveLength(1);
    expect(root.querySelector('form')?.getAttribute('aria-busy')).toBe('true');
    expect(root.querySelector('[data-action-submit] [data-spinner]')).not.toBeNull();
    await interact(() => release());
    await settle();
    expect(root.querySelector('form')?.getAttribute('aria-busy')).not.toBe('true');
    expect(root.querySelector('[data-spinner]')).toBeNull();
    if (fail) expect(root.querySelector('[role="alert"]')?.textContent).toContain('Add refused');
    else expect(root.querySelector('[data-add-mcp-added]')).not.toBeNull();
  });

  it(`spins on Restart now, sends once and clears on ${fail ? 'refusal' : 'success'}`, async () => {
    let release!: () => void;
    const { root, calls } = await open({
      [PREVIEW_PROJECT]: projectPreview(),
      [ADD_PROJECT]: projectAdded,
      [RESTART]: async () => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        if (fail) throw new Error('Reload refused');
        return { restarted: [{ id: 'f1' }], queued: [], skipped: [], failed: [] };
      },
    });
    await fillCommand(root);
    await submit(root);
    await click(root, '[data-add-mcp-reload]');
    await interact(() => {
      const button = must(root.querySelector<HTMLButtonElement>('[data-add-mcp-reload-confirm]'), 'restart');
      button.click();
      button.click();
    });
    const button = must(root.querySelector<HTMLButtonElement>('[data-add-mcp-reload-confirm]'), 'pending restart');
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('[data-spinner]')).not.toBeNull();
    expect(calls.filter(call => call.route === RESTART)).toHaveLength(1);
    await interact(() => release());
    await settle();
    expect(root.querySelector('[data-spinner]')).toBeNull();
    if (fail) expect(root.querySelector('[role="alert"]')?.textContent).toContain('Reload refused');
  });
}
