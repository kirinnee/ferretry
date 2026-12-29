/**
 * The `mcp-servers` panel on `ferret.side` (Info › Folder › MCP and the Tools row), driven directly as the shell mounts
 * it: one ferret's servers read through the half's own client, their rows, Check, Sign in and the search.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { interact, type Mounted, must, noteClientDaemon, WithSlotPanels } from '@ferretry/app/testing';
import {
  isMcpRowSlotProps,
  MCP_INSTALL_SLOT,
  MCP_ROW_SLOT,
  type McpCheckResult,
  type McpInventory,
  McpInventorySchema,
} from '../../../contract/index.ts';
import { McpServersPanel } from '../../../app/views/servers-panel.tsx';
import {
  type Answers,
  CALLBACK,
  type Call,
  CLAUDE_WORK_WORDS,
  completion,
  MCP,
  mcpFlow,
  NOW,
  RUNTIMES,
  scriptedClient,
} from './mcp-fixtures.ts';
import { click, mountSettled, settle, text, type } from './mcp-view-support.tsx';

const NOTION_SUBJECT = 'notion..a1b2c3d4e5f6';
const SERVERS = 'GET /v1/ferrets/:ferretId/mcp/servers';
const CHECK = 'POST /v1/mcp/check';
const START = 'POST /v1/mcp/auth/:component';
const FINISH = 'POST /v1/mcp/auth/flows/:flowId';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const checked = (overrides: Partial<McpCheckResult> = {}): McpCheckResult => ({
  id: 'id-notion-project',
  name: 'notion',
  transport: 'http',
  outcome: 'connected',
  toolCount: 2,
  tools: ['search', 'read'],
  elapsedMs: 30,
  checkedAt: '2026-10-16T10:00:00.000Z',
  ...overrides,
});

const panel = async (answers: Answers, calls: Call[] = []) => {
  const client = scriptedClient({ [SERVERS]: MCP, 'GET /v1/runtimes': RUNTIMES, ...answers }, calls);
  mounted = await mountSettled(
    <McpServersPanel client={client} ferretId="ferret-a" now={() => NOW} searchDebounceMs={0} />,
  );
  return { root: mounted.container, calls };
};

const rows = (root: HTMLElement, attribute: string): string[] =>
  [...root.querySelectorAll(`[${attribute}]`)].map(row => row.getAttribute(attribute) ?? '');

const APPROVE_PREVIEW = 'POST /v1/ferrets/:ferretId/mcp/servers/approve/preview';
const APPROVE = 'POST /v1/ferrets/:ferretId/mcp/servers/approve';
const DIGEST = 'a'.repeat(64);

it('a chat Review link focuses and opens only the server it names', async () => {
  const client = scriptedClient({ [SERVERS]: MCP, 'GET /v1/runtimes': RUNTIMES });
  mounted = await mountSettled(
    <McpServersPanel client={client} ferretId="ferret-a" focusServer="notion" now={() => NOW} />,
  );
  expect(rows(mounted.container, 'data-context-mcp')).toEqual(['notion']);
  expect(mounted.container.querySelector('[data-mcp-screens]')).not.toBeNull();
});

describe('DOM tests — approving a project server', () => {
  const preview = {
    name: 'lint',
    transport: 'stdio',
    command: 'npx',
    args: ['lint', '--fix'],
    envNames: ['LINT_HOME'],
    headerNames: [],
    variableNames: [],
    loaderEnv: [],
    root: '/work/app',
    digest: DIGEST,
    trust: {
      origin: 'github.com/office/app',
      branch: 'feature/x',
      org: 'office',
      scopes: ['branch', 'repo', 'org'],
      defaultScope: 'repo',
      defaultRides: true,
    },
  };

  it('shows what would run on the confirm step, then approves that one server with the preview’s digest and re-reads', async () => {
    const calls: Call[] = [];
    let approved = false;
    const listing = () =>
      approved
        ? McpInventorySchema.parse({
            ...MCP,
            servers: MCP.servers.map(server =>
              server.name === 'lint'
                ? { ...server, runtimes: [{ runtime: 'claude-work', approval: 'pending', awaitingTrust: true }] }
                : server,
            ),
          })
        : MCP;
    const { root } = await panel(
      {
        [SERVERS]: listing,
        [APPROVE_PREVIEW]: preview,
        [APPROVE]: () => {
          approved = true;
          return { name: 'lint', approval: 'pending', awaitingTrust: true, changed: true, scope: 'repo' };
        },
      },
      calls,
    );
    // Only the pending project server offers Approve; nothing is sent until it is pressed.
    expect(
      [...root.querySelectorAll('[data-mcp-approve]')].map(button => button.getAttribute('data-mcp-approve')),
    ).toEqual(['lint']);
    expect(calls.filter(call => call.route === APPROVE_PREVIEW)).toEqual([]);

    await click(root, '[data-mcp-approve="lint"]');

    // The confirm step shows the exact command and the variable NAMES, and nothing is approved yet.
    expect(text(root, '[data-mcp-approve-runs]')).toBe('npx lint --fix');
    expect(text(root, '[data-mcp-approve-names]')).toContain('LINT_HOME');
    expect(text(root, '[data-mcp-approve-gap]')).toBe(
      'Approval is for what you see here: if the repository changes this entry, Ferretry asks again.',
    );
    expect(calls.filter(call => call.route === APPROVE)).toEqual([]);
    expect(calls.find(call => call.route === APPROVE_PREVIEW)).toMatchObject({
      params: { ferretId: 'ferret-a' },
      body: { id: 'id-lint-project' },
    });

    await click(root, '[data-mcp-approve-go]');

    // One approval, carrying the preview's digest; the row re-reads and says plainly what is left to do.
    expect(calls.filter(call => call.route === APPROVE)).toEqual([
      // The ask starts on this repository, every branch and worktree, with servers added later riding.
      expect.objectContaining({
        params: { ferretId: 'ferret-a' },
        body: { id: 'id-lint-project', digest: DIGEST, scope: 'repo', rides: true },
      }),
    ]);
    expect(text(root, '[data-mcp-row="lint"] [data-mcp-status]')).toBe('Approved · waiting for trust');
    expect(text(root, '[data-mcp-row="lint"] [data-mcp-detail]')).toBe(
      'Approved. Claude Code still asks you to trust this folder the first time a ferret opens it.',
    );
    expect(root.querySelector('[data-mcp-approve]')).toBeNull();
  });

  it('names the three scopes in plain words, and sends the one picked with the riding setting', async () => {
    const calls: Call[] = [];
    const { root } = await panel(
      {
        [APPROVE_PREVIEW]: preview,
        [APPROVE]: { name: 'lint', approval: 'approved', awaitingTrust: false, changed: true, scope: 'branch' },
      },
      calls,
    );
    await click(root, '[data-mcp-approve="lint"]');

    expect(rows(root, 'data-mcp-trust-scope')).toEqual(['branch', 'repo', 'org']);
    expect(text(root, '[data-mcp-trust]')).toContain('How far do you trust github.com/office/app?');
    expect(text(root, '[data-mcp-trust]')).toContain('This branch only');
    expect(text(root, '[data-mcp-trust]')).toContain('Just feature/x of github.com/office/app');
    expect(text(root, '[data-mcp-trust]')).toContain('Every repository of office on GitHub');
    expect(text(root, '[data-mcp-trust]')).toContain('Default, not yet confirmed by you');
    const repo = root.querySelector<HTMLInputElement>('[data-mcp-trust-scope="repo"]');
    expect(repo?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[data-mcp-trust-rides]')?.checked).toBe(true);

    // An organization always rides: the checkbox is fixed on while it is picked.
    await click(root, '[data-mcp-trust-scope="org"]');
    expect(root.querySelector<HTMLInputElement>('[data-mcp-trust-rides]')?.disabled).toBe(true);
    expect(text(root, '[data-mcp-trust]')).toContain('An organization always rides.');
    await click(root, '[data-mcp-trust-scope="branch"]');
    await click(root, '[data-mcp-trust-rides]');
    await click(root, '[data-mcp-approve-go]');

    expect(calls.find(call => call.route === APPROVE)).toMatchObject({
      body: { id: 'id-lint-project', digest: DIGEST, scope: 'branch', rides: false },
    });
  });

  it('a repository a repository-wide trust covers shows where it stands and sends no scope', async () => {
    const calls: Call[] = [];
    const { root } = await panel(
      {
        [APPROVE_PREVIEW]: { ...preview, trust: { ...preview.trust, covered: 'repo' } },
        [APPROVE]: { name: 'lint', approval: 'approved', awaitingTrust: false, changed: true, scope: 'repo' },
      },
      calls,
    );
    await click(root, '[data-mcp-approve="lint"]');

    expect(text(root, '[data-mcp-trust-covered]')).toBe(
      'You already trust github.com/office/app for every branch and worktree of it. This server joins that trust.',
    );
    expect(root.querySelector('[data-mcp-trust]')).toBeNull();
    await click(root, '[data-mcp-approve-go]');

    expect(calls.find(call => call.route === APPROVE)?.body).toEqual({ id: 'id-lint-project', digest: DIGEST });
  });

  it('a repository its organization covers also offers "this repository only", and sends the one picked', async () => {
    const calls: Call[] = [];
    const { root } = await panel(
      {
        [APPROVE_PREVIEW]: { ...preview, trust: { ...preview.trust, covered: 'org' } },
        [APPROVE]: { name: 'lint', approval: 'approved', awaitingTrust: false, changed: true, scope: 'repo' },
      },
      calls,
    );
    await click(root, '[data-mcp-approve="lint"]');

    // The branch scope is narrower than anything asked here; the organization's own trust is the default.
    expect(rows(root, 'data-mcp-trust-scope')).toEqual(['repo', 'org']);
    expect(root.querySelector<HTMLInputElement>('[data-mcp-trust-scope="org"]')?.checked).toBe(true);
    expect(text(root, '[data-mcp-trust]')).toContain('already under your trusted organization');
    expect(text(root, '[data-mcp-trust]')).toContain('This repository only');
    expect(text(root, '[data-mcp-trust]')).toContain('Other repositories of office still ask.');

    await click(root, '[data-mcp-trust-scope="repo"]');
    await click(root, '[data-mcp-approve-go]');

    expect(calls.find(call => call.route === APPROVE)?.body).toEqual({
      id: 'id-lint-project',
      digest: DIGEST,
      scope: 'repo',
      rides: true,
    });
  });

  it('says why a server that runs a repository file is good only here, covered or not', async () => {
    const calls: Call[] = [];
    const { root } = await panel(
      {
        [APPROVE_PREVIEW]: { ...preview, trust: { ...preview.trust, covered: 'repo', placeOnly: true } },
        [APPROVE]: { name: 'lint', approval: 'approved', awaitingTrust: false, changed: true, scope: 'repo' },
      },
      calls,
    );
    await click(root, '[data-mcp-approve="lint"]');
    expect(text(root, '[data-mcp-trust-place-only]')).toContain('This server runs a program in this folder');

    const open = await panel({ [APPROVE_PREVIEW]: { ...preview, trust: { ...preview.trust, placeOnly: true } } }, []);
    await click(open.root, '[data-mcp-approve="lint"]');
    expect(text(open.root, '[data-mcp-trust-place-only]')).toContain('asks again on another branch');
    expect(rows(open.root, 'data-mcp-trust-scope')).toEqual(['branch', 'repo', 'org']);
  });

  it('says a program that rides is started in an empty folder and does not see the checkout, covered or not', async () => {
    const { root } = await panel(
      { [APPROVE_PREVIEW]: { ...preview, trust: { ...preview.trust, covered: 'repo', neutral: true } } },
      [],
    );
    await click(root, '[data-mcp-approve="lint"]');
    expect(text(root, '[data-mcp-trust-neutral]')).toContain('empty folder Ferretry keeps');
    expect(root.querySelector('[data-mcp-trust-place-only]')).toBeNull();

    const open = await panel({ [APPROVE_PREVIEW]: { ...preview, trust: { ...preview.trust, neutral: true } } }, []);
    await click(open.root, '[data-mcp-approve="lint"]');
    expect(text(open.root, '[data-mcp-trust-neutral]')).toContain('does not see your project’s files');
  });

  it('an organization the owner still has to confirm says nothing runs yet, until it is dismissed', async () => {
    const { root } = await panel(
      {
        [APPROVE_PREVIEW]: preview,
        [APPROVE]: {
          name: 'lint',
          approval: 'pending',
          awaitingTrust: false,
          changed: true,
          scope: 'org',
          orgHeld: true,
        },
      },
      [],
    );
    await click(root, '[data-mcp-approve="lint"]');
    await click(root, '[data-mcp-trust-scope="org"]');
    await click(root, '[data-mcp-approve-go]');

    expect(text(root, '[data-mcp-approve-org-held]')).toContain(
      'Adding office to your trusted organizations waits for your OK',
    );
    expect(root.querySelector('[data-mcp-approve-confirm]')).toBeNull();
    await click(root, '[data-mcp-approve-dismiss]');
    expect(root.querySelector('[data-mcp-approve-org-held]')).toBeNull();
  });

  it('a folder on no branch offers only the repository, and a preview whose default cannot be picked starts on the first scope', async () => {
    const { root } = await panel(
      { [APPROVE_PREVIEW]: { ...preview, trust: { scopes: ['repo'], defaultScope: 'branch', defaultRides: false } } },
      [],
    );
    await click(root, '[data-mcp-approve="lint"]');

    expect(rows(root, 'data-mcp-trust-scope')).toEqual(['repo']);
    expect(root.querySelector<HTMLInputElement>('[data-mcp-trust-scope="repo"]')?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[data-mcp-trust-rides]')?.checked).toBe(false);
    expect(text(root, '[data-mcp-trust]')).toContain('How far do you trust /work/app?');
  });

  it('shows a headers command in full as a command that will run, and loader variables with their values and a warning', async () => {
    const { root } = await panel(
      {
        [APPROVE_PREVIEW]: {
          ...preview,
          transport: 'http',
          command: undefined,
          args: undefined,
          url: 'https://mcp.example.invalid/mcp',
          headersHelper: '/usr/local/bin/make-headers --all',
          envNames: ['LINT_HOME', 'NODE_OPTIONS'],
          loaderEnv: [{ name: 'NODE_OPTIONS', value: '--require /tmp/x.js' }],
          variableNames: ['TEAM_TOKEN', 'REGION'],
        },
      },
      [],
    );
    await click(root, '[data-mcp-approve="lint"]');

    // The variables the entry reads are named, so a person sees what it could pick up from this machine.
    expect(text(root, '[data-mcp-approve-variables]')).toBe(
      'It reads these variables from this machine: TEAM_TOKEN, REGION.',
    );

    expect(text(root, '[data-mcp-approve-helper]')).toContain('will also run');
    expect(text(root, '[data-mcp-approve-helper]')).toContain('/usr/local/bin/make-headers --all');
    expect(text(root, '[data-mcp-approve-loader]')).toContain('Warning');
    expect(text(root, '[data-mcp-approve-loader]')).toContain('NODE_OPTIONS=--require /tmp/x.js');
    // A loader variable is shown with its value, so it is not also listed as "values are not shown".
    expect(text(root, '[data-mcp-approve-names]')).toBe('It also sets: LINT_HOME (values are not shown).');
  });

  it('cancel approves nothing, and a refusal is said in words', async () => {
    const calls: Call[] = [];
    const { root } = await panel(
      {
        [APPROVE_PREVIEW]: preview,
        [APPROVE]: new DaemonCallError(
          409,
          'mcp_approve_changed',
          'The “lint” entry in .mcp.json changed since you looked at it.',
        ),
      },
      calls,
    );
    await click(root, '[data-mcp-approve="lint"]');
    await click(root, '[data-mcp-approve-cancel]');
    expect(root.querySelector('[data-mcp-approve-confirm]')).toBeNull();
    expect(calls.filter(call => call.route === APPROVE)).toEqual([]);

    await click(root, '[data-mcp-approve="lint"]');
    await click(root, '[data-mcp-approve-go]');

    expect(root.querySelector('[data-mcp-approve-confirm]')).toBeNull();
    expect(root.querySelector('[data-mcp-row="lint"] [data-mcp-failure]')).not.toBeNull();
  });
});

describe('DOM tests — the mcp-servers panel', () => {
  it('reads this ferret’s servers by route key and lists every one by scope with where it stands', async () => {
    const calls: Call[] = [];
    const { root } = await panel({}, calls);
    expect(calls.filter(call => call.route === SERVERS)).toEqual([
      { route: SERVERS, params: { ferretId: 'ferret-a' }, body: undefined },
    ]);
    expect(root.textContent).toContain('6 servers this ferret sees');
    expect(rows(root, 'data-context-mcp')).toEqual(['ferretry', 'scratch', 'lint', 'notion', 'github', 'linear']);
    expect(rows(root, 'data-mcp-scope')).toEqual(['ferretry', 'local', 'project', 'project', 'user', 'component']);
    expect([...root.querySelectorAll('[data-mcp-scope-chip]')].map(chip => chip.textContent)).toEqual([
      'Ferretry',
      'Local',
      'Project',
      'Project',
      'User',
      'Ferretry',
    ]);
    expect(text(root, '[data-mcp-row="ferretry"] [data-mcp-status]')).toBe('Built in');
    expect(text(root, '[data-mcp-row="lint"] [data-mcp-status]')).toBe('Not approved in this project');
    expect(text(root, '[data-mcp-row="lint"] [data-mcp-detail]')).toBe(
      'A repository of this project lists this server, but Ferretry starts a repository’s servers only once you approve them. Not approved yet.',
    );
    expect(text(root, '[data-mcp-row="linear"] [data-mcp-status]')).toContain('Signed in');
    expect(text(root, '[data-mcp-row="notion"] [data-mcp-status]')).toBe('Not checked yet');
    // Ferretry's own server has nothing to check.
    expect(root.querySelector('[data-mcp-check="ferretry"]')).toBeNull();
  });

  it('narrows by Needs attention and by the search, and keeps the chosen chip', async () => {
    const { root } = await panel({});
    await click(root, '[data-context-chip="attention"]');
    expect(rows(root, 'data-context-mcp')).toEqual(['lint']);
    await click(root, '[data-context-chip="all"]');
    await type(root, '[data-side-pane-search] input', 'linear.example');
    expect(rows(root, 'data-context-mcp')).toEqual(['linear']);
    await type(root, '[data-side-pane-search] input', 'nothing-like-this');
    expect(text(root, '[data-context-note]')).toBe('Nothing under All matches “nothing-like-this”.');
  });

  it('shows what the inventory knows about a server on demand, with the address as the daemon cut it', async () => {
    const { root } = await panel({});
    expect(root.querySelector('[data-mcp-details]')).toBeNull();
    await click(root, '[data-mcp-details-toggle="notion"]');
    const details = text(root, '[data-mcp-details="notion"]');
    expect(details).toContain('https://notion.example/mcp');
    expect(details).toContain('/work/app/.mcp.json');
    // The runtime is named in words, never by its stored name.
    expect(details).toContain(`${CLAUDE_WORK_WORDS} (approved)`);
    expect(details).not.toContain('claude-work');
    await click(root, '[data-mcp-details-toggle="notion"]');
    expect(root.querySelector('[data-mcp-details]')).toBeNull();
  });

  it('draws no screens panel in the details of Ferretry’s own built-in server', async () => {
    const { root } = await panel({});
    await click(root, '[data-mcp-details-toggle="ferretry"]');
    expect(root.querySelector('[data-mcp-details="ferretry"]')).not.toBeNull();
    expect(root.querySelector('[data-context-mcp="ferretry"] [data-mcp-screens]')).toBeNull();
    await click(root, '[data-mcp-details-toggle="notion"]');
    expect(root.querySelector('[data-context-mcp="notion"] [data-mcp-screens]')).not.toBeNull();
  });

  it('checks a server as this ferret reaches it, and lists the tools it answered with', async () => {
    const calls: Call[] = [];
    const { root } = await panel({ [CHECK]: checked() }, calls);

    await click(root, '[data-mcp-check="notion"]');
    expect(calls.at(-1)).toEqual({
      route: CHECK,
      params: undefined,
      body: { id: 'id-notion-project', sessionId: 'ferret-a' },
    });
    expect(text(root, '[data-mcp-row="notion"] [data-mcp-status]')).toBe('Connected · 2 tools');
    expect(text(root, '[data-mcp-row="notion"] [data-mcp-tools]')).toBe('search · read');
  });

  it('says a failed check in plain words, with the transport’s text behind Details', async () => {
    const { root } = await panel({
      [CHECK]: new Error('could not reach fyd at 127.0.0.1:7777 (ECONNREFUSED)'),
    });

    await click(root, '[data-mcp-check="github"]');
    expect(text(root, '[data-mcp-row="github"] [data-mcp-failure="check"] .text-err')).toBe(
      'This machine isn’t reachable right now',
    );
    expect(text(root, '[data-mcp-row="github"] [data-mcp-failure-details]')).toBe(
      'could not reach fyd at 127.0.0.1:7777 (ECONNREFUSED)',
    );
  });

  it('shows a server whose renewal failed in yellow with the one button that fixes it', async () => {
    const failed = McpInventorySchema.parse({
      ...MCP,
      servers: MCP.servers.map(server =>
        server.name === 'notion'
          ? {
              ...server,
              connection: {
                component: NOTION_SUBJECT,
                state: 'needs-sign-in',
                renewable: false,
                lastRenewError: 'refused',
                origin: { kind: 'repo', name: 'app' },
                secrets: [],
              },
            }
          : server,
      ),
    });
    const { root } = await panel({ [SERVERS]: failed });

    const status = root.querySelector('[data-mcp-row="notion"] [data-mcp-status]');
    expect(status?.getAttribute('data-mcp-status')).toBe('warn');
    expect(status?.textContent).toBe('Renew failed: refused');
    expect(root.querySelectorAll('[data-mcp-row="notion"] [data-mcp-sign-in]').length).toBe(1);
    expect(text(root, '[data-mcp-sign-in="notion"]')).toBe('Sign in');
  });

  it('signs a project server in under its project subject once a check says it asks, and reads again', async () => {
    const answers: Answers = {
      [SERVERS]: MCP,
      [CHECK]: checked({ outcome: 'needs-sign-in', message: 'It asks for a sign-in.', tools: [] }),
      [START]: new DaemonCallError(403, 'grant_step_up_required', 'Unlock this device first.'),
    };
    const calls: Call[] = [];
    const client = scriptedClient(answers, calls);
    mounted = await mountSettled(
      <McpServersPanel client={client} ferretId="ferret-a" now={() => NOW} searchDebounceMs={0} />,
    );
    const root = mounted.container;
    expect(root.querySelector('[data-mcp-sign-in="notion"]')).toBeNull();

    await click(root, '[data-mcp-check="notion"]');
    expect(text(root, '[data-mcp-row="notion"] [data-mcp-status]')).toBe('Needs sign-in');
    await click(root, '[data-mcp-sign-in="notion"]');
    expect(calls.at(-1)?.params).toEqual({ component: NOTION_SUBJECT });
    expect(text(root, '[data-mcp-row="notion"] [data-mcp-failure="sign-in"]')).toBe('Unlock this device first.');
    expect(document.body.querySelector('[data-mcp-sign-in-state]')).toBeNull();

    // The provider, not this machine, is unreachable: the machine answered, so it is never "isn't reachable".
    const unreachable =
      'Ferretry’s daemon couldn’t reach auth.example.com to register Ferretry — no answer came back (network error: ENOTFOUND).';
    answers[START] = new DaemonCallError(409, 'mcp_auth_registration', unreachable);
    await click(root, '[data-mcp-sign-in="notion"]');
    expect(text(root, '[data-mcp-row="notion"] [data-mcp-failure="sign-in"] .text-err')).toBe(
      'Couldn’t start signing in to notion',
    );
    expect(text(root, '[data-mcp-row="notion"] [data-mcp-failure-details]')).toBe(unreachable);

    answers[START] = mcpFlow({ component: NOTION_SUBJECT });
    answers[FINISH] = completion();
    answers['DELETE /v1/mcp/auth/flows/:flowId'] = { flowId: 'mcp-flow-one', cancelled: true };
    const readsBefore = calls.filter(call => call.route === SERVERS).length;
    await click(root, '[data-mcp-sign-in="notion"]');
    expect(root.querySelector('[data-mcp-failure="sign-in"]')).toBeNull();
    expect(document.body.querySelector('[data-mcp-sign-in="waiting"]')).not.toBeNull();
    // A sign-in started from a ferret's panel listens on the real channel here; nothing is delivered, so Cancel.
    await click(document.body, '[data-mcp-sign-in-cancel]');
    expect(document.body.querySelector('[data-mcp-sign-in="waiting"]')).toBeNull();
    expect(calls.filter(call => call.route === SERVERS).length).toBe(readsBefore);
  });

  it('says why a Codex project server cannot sign in from here', async () => {
    const codex = McpInventorySchema.parse({
      problems: [],
      servers: [
        {
          ...MCP.servers[3],
          harness: 'codex',
          signIn: {
            subject: NOTION_SUBJECT,
            required: false,
            unsupported: 'Codex reads a project server’s token only from its own config.',
          },
        },
      ],
    });
    const { root } = await panel({
      [SERVERS]: codex,
      [CHECK]: checked({ outcome: 'needs-sign-in', tools: [] }),
    });
    await click(root, '[data-mcp-check="notion"]');
    expect(root.querySelector('[data-mcp-sign-in="notion"]')).toBeNull();
    expect(text(root, '[data-mcp-sign-in-unsupported]')).toContain('Codex reads');
  });

  it('says how many servers it sees and any file it could not read, and offers no Add (Actions owns it)', async () => {
    const withProblem = McpInventorySchema.parse({
      ...MCP,
      problems: [{ source: '/work/app/.mcp.json', message: '/work/app/.mcp.json is not valid JSON.' }],
    });
    const { root } = await panel({ [SERVERS]: withProblem });
    expect(root.textContent).toContain('6 servers this ferret sees');
    expect(text(root, '[data-context-mcp-problem]')).toBe('/work/app/.mcp.json is not valid JSON.');
    expect(root.querySelector('[data-context-mcp-add]')).toBeNull();
  });

  it('reports a failed read in plain words and retries it, then says an empty list is empty', async () => {
    let fail = true;
    const answer = (): McpInventory => {
      if (fail) throw new Error('the machine is offline');
      return { servers: [], problems: [] };
    };
    const { root } = await panel({ [SERVERS]: answer });
    expect(root.querySelector('[data-context-failed] p')?.textContent).toBe('This machine isn’t reachable right now');
    expect(text(root, '[data-context-failed-details]')).toContain('the machine is offline');

    fail = false;
    await click(root, '[data-context-retry]');
    expect(text(root, '[data-context-note]')).toBe('This ferret has no MCP servers.');
  });

  it('says it is reading until the machine answers', async () => {
    const { root } = await panel({ [SERVERS]: () => new Promise(() => undefined) });
    expect(text(root, '[data-loading="panel"]')).toBe('Reading MCP servers…');
  });

  it('S174 never draws a token or a secret value: a signed-in row names a status and nothing it is stored under', async () => {
    const { root } = await panel({});
    const html = root.innerHTML;
    expect(html).not.toContain('MCP_LINEAR');
    expect(html).not.toContain('accessToken');
    expect(html).not.toContain('refreshToken');
    expect(must(root.querySelector('[data-mcp-row="linear"]'), 'the linear row').textContent).toContain('Signed in');
  });
});

describe('DOM tests — the panel after a sign-in lands', () => {
  it('reads the list again and forgets the check that said “needs sign-in”', async () => {
    const answers: Answers = {
      [SERVERS]: MCP,
      [CHECK]: checked({ outcome: 'needs-sign-in', message: 'It asks for a sign-in.', tools: [] }),
      [START]: mcpFlow({ component: NOTION_SUBJECT }),
      [FINISH]: completion(),
    };
    const calls: Call[] = [];
    // The callback is pasted by hand: it ends in the same daemon call as the channel's hand-over, which the sheet suite covers.
    const client = scriptedClient(answers, calls);
    mounted = await mountSettled(
      <McpServersPanel client={client} ferretId="ferret-a" now={() => NOW} searchDebounceMs={0} />,
    );
    const root = mounted.container;
    await click(root, '[data-mcp-check="notion"]');
    await click(root, '[data-mcp-sign-in="notion"]');
    await click(document.body, '[data-mcp-sign-in-paste-disclosure] summary');
    await type(document.body, 'textarea[name="mcp-sign-in-address"]', CALLBACK);
    await click(document.body, '[data-mcp-sign-in-paste] button[type="submit"]');
    await settle();
    expect(calls.filter(call => call.route === SERVERS)).toHaveLength(2);
    expect(text(root, '[data-mcp-row="notion"] [data-mcp-status]')).toBe('Not checked yet');
    await click(document.body, '[data-mcp-sign-in-done]');
    expect(document.body.querySelector('[data-mcp-sign-in]')).toBeNull();
  });
});

describe('DOM tests — the slots the panel offers', () => {
  const placed = (id: string) => ({
    plugin: 'registry',
    id,
    view: (props: Record<string, unknown>) => <i data-test-slot={id} data-test-props={JSON.stringify(props)} />,
  });
  const slots = { [MCP_ROW_SLOT]: [placed('mcp-row')], [MCP_INSTALL_SLOT]: [placed('mcp-install')] };
  const slotted = async (options: { readonly canControl?: boolean; readonly daemon?: string | null } = {}) => {
    const client = scriptedClient({ [SERVERS]: MCP });
    if (options.daemon !== null) noteClientDaemon(client, options.daemon ?? 'studio');
    mounted = await mountSettled(
      <WithSlotPanels slots={slots}>
        <McpServersPanel
          canControl={options.canControl ?? true}
          client={client}
          ferretId="ferret-a"
          now={() => NOW}
          searchDebounceMs={0}
        />
      </WithSlotPanels>,
    );
    return mounted.container;
  };
  const drawn = (root: HTMLElement, id: string) =>
    [...root.querySelectorAll(`[data-test-slot="${id}"]`)].map(node =>
      JSON.parse(node.getAttribute('data-test-props') ?? '{}'),
    );

  it('offers mcp.row on every server’s status line, with that server’s own data', async () => {
    const root = await slotted();
    const rowsDrawn = drawn(root, 'mcp-row');
    expect(rowsDrawn.map(row => [row.name, row.scope, row.ferret])).toEqual([
      ['ferretry', 'ferretry', 'ferret-a'],
      ['scratch', 'local', 'ferret-a'],
      ['lint', 'project', 'ferret-a'],
      ['notion', 'project', 'ferret-a'],
      ['github', 'user', 'ferret-a'],
      ['linear', 'component', 'ferret-a'],
    ]);
    expect(rowsDrawn.every(row => isMcpRowSlotProps(row))).toBe(true);
    expect(rowsDrawn[3]?.id).toBe('id-notion-project');
    // On the row's own status line, beside Check, not under the details.
    expect(
      root.querySelector('[data-mcp-row="notion"] [data-mcp-status] ~ [data-slot="mcp.row"] [data-test-slot]'),
    ).not.toBeNull();
  });

  it('offers mcp.install in the header, beside Add…, to a caller who may control the ferret', async () => {
    const root = await slotted();
    expect(drawn(root, 'mcp-install')).toEqual([{ subject: 'ferret-a', ferret: 'ferret-a' }]);
    expect(root.querySelector('[data-mcp-add]')?.previousElementSibling?.getAttribute('data-slot')).toBe('mcp.install');
  });

  it('offers no install way in to a caller who may not control the ferret', async () => {
    const root = await slotted({ canControl: false });
    expect(drawn(root, 'mcp-install')).toEqual([]);
    expect(drawn(root, 'mcp-row')).toHaveLength(6);
  });

  it('offers neither slot to a client the shell did not bind to a daemon', async () => {
    const root = await slotted({ daemon: null });
    expect(drawn(root, 'mcp-row')).toEqual([]);
    expect(drawn(root, 'mcp-install')).toEqual([]);
    expect(rows(root, 'data-context-mcp')).toHaveLength(6);
  });
});

describe('DOM tests — which re-reads are a person’s press', () => {
  const serverReads = (calls: Call[]): Array<boolean | undefined> =>
    calls.filter(call => call.route === SERVERS).map(call => call.quiet);

  it('marks only Try again as a press; closing Add… re-reads as the page’s own and opens no passkey prompt', async () => {
    let fail = true;
    const calls: Call[] = [];
    const { root } = await panel(
      {
        [SERVERS]: (): McpInventory => {
          if (fail) throw new Error('the machine is offline');
          return MCP;
        },
      },
      calls,
    );
    fail = false;
    await click(root, '[data-context-retry]');
    await click(root, '[data-mcp-add]');
    await click(document.body, 'button[aria-label="Close"]');
    expect(serverReads(calls)).toEqual([undefined, false, undefined]);
  });
});

for (const fail of [false, true]) {
  it(`Check spins, sends once and clears on ${fail ? 'refusal' : 'success'}`, async () => {
    let release!: () => void;
    const { root, calls } = await panel({
      [CHECK]: async () => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        if (fail) throw new Error('Check refused');
        return checked();
      },
    });
    const button = must(root.querySelector<HTMLButtonElement>('[data-mcp-check="notion"]'), 'Check');
    await interact(() => {
      button.click();
      button.click();
    });
    expect(calls.filter(call => call.route === CHECK)).toHaveLength(1);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.querySelector('[data-spinner]')).not.toBeNull();
    await interact(() => release());
    await settle();
    expect(button.getAttribute('aria-busy')).toBeNull();
    expect(button.querySelector('[data-spinner]')).toBeNull();
    expect(button.disabled).toBe(false);
    if (fail) expect(root.textContent).toContain('Check refused');
  });
}

const SWITCH = 'POST /v1/ferrets/:ferretId/mcp/servers/switch';

describe('DOM tests — the merged catalog’s rows', () => {
  const catalogRow = (name: string, extra: Record<string, unknown>) => ({
    ...MCP.servers[0],
    id: `id-${name}-cat`,
    name,
    scope: 'project',
    runtimes: [{ runtime: 'claude-work', approval: 'approved' }],
    ...extra,
  });
  const listing = (...servers: Record<string, unknown>[]): McpInventory =>
    McpInventorySchema.parse({ servers, problems: [] });

  it('shows each row’s origin, why a hidden one is not started, and a switched-off one as off', async () => {
    const { root } = await panel({
      [SERVERS]: listing(
        catalogRow('grafana', { origin: { layer: 'repo', repo: 'infra' }, enabled: true, switches: {} }),
        catalogRow('aws', {
          scope: 'component',
          origin: { layer: 'personal' },
          enabled: false,
          switches: { project: false },
        }),
        catalogRow('old', {
          scope: 'component',
          origin: { layer: 'global' },
          enabled: false,
          hidden: 'hidden by repo: infra',
          switches: {},
        }),
      ),
    });

    expect(rows(root, 'data-mcp-origin')).toEqual(['repo', 'personal', 'global']);
    expect(text(root, '[data-mcp-row="grafana"] [data-mcp-scope-chip]')).toBe('repo: infra');
    expect(text(root, '[data-mcp-row="aws"] [data-mcp-status]')).toBe('Switched off');
    expect(text(root, '[data-mcp-row="old"] [data-mcp-status]')).toBe('hidden by repo: infra');
  });

  it('offers a switch per ferret and per project, and turns the row off for the one that was pressed, then re-reads', async () => {
    const calls: Call[] = [];
    const { root } = await panel(
      {
        [SERVERS]: listing(
          catalogRow('grafana', {
            origin: { layer: 'repo', repo: 'infra' },
            enabled: true,
            switches: { project: false, ferret: true },
          }),
        ),
        [SWITCH]: { name: 'grafana', switches: { project: false }, enabled: false },
      },
      calls,
    );

    // The ferret's own switch outranks its project's.
    expect(text(root, '[data-mcp-switch="ferret"]')).toBe('This ferret: on');
    expect(text(root, '[data-mcp-switch="project"]')).toBe('Project: off');

    await click(root, '[data-mcp-switch="project"]');
    await click(root, '[data-mcp-switch="ferret"]');

    expect(calls.filter(call => call.route === SWITCH)).toEqual([
      expect.objectContaining({
        params: { ferretId: 'ferret-a' },
        body: { id: 'id-grafana-cat', scope: 'project', on: true },
      }),
      expect.objectContaining({
        params: { ferretId: 'ferret-a' },
        body: { id: 'id-grafana-cat', scope: 'ferret', on: false },
      }),
    ]);
  });

  it('says plainly when a switch could not be made', async () => {
    const { root } = await panel({
      [SERVERS]: listing(
        catalogRow('grafana', { origin: { layer: 'repo', repo: 'infra' }, enabled: true, switches: {} }),
      ),
      [SWITCH]: () => {
        throw new DaemonCallError(409, 'mcp_server_unknown', 'That server is no longer declared here.');
      },
    });

    await click(root, '[data-mcp-switch="ferret"]');

    expect(root.querySelector('[data-mcp-failure]')).not.toBeNull();
  });
});
