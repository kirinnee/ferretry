/** Settings › MCP › Trusted repositories: each approval with its scope, narrowed or taken back (docs/mcp-scopes.md › Trust scopes). */
import { afterEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import type { Mounted } from '@ferretry/app/testing';
import type { McpTrustItem } from '../../../contract/index.ts';
import { McpTrustSection } from '../../../app/views/trust-section.tsx';
import { type Answers, type Call, scriptedClient } from './mcp-fixtures.ts';
import { click, mountSettled, text } from './mcp-view-support.tsx';

const TRUST = 'GET /v1/mcp/trust';
const REVOKE = 'POST /v1/mcp/trust/revoke';
const NARROW = 'POST /v1/mcp/trust/narrow';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const ITEMS: readonly McpTrustItem[] = [
  {
    id: '0000000000000001',
    scope: 'branch',
    label: 'github.com/liftoff/app',
    branch: 'feature/x',
    where: 'feature/x',
    servers: ['build'],
    rides: false,
    narrow: [],
  },
  {
    id: '0000000000000002',
    scope: 'repo',
    label: '/work/scratch/.git',
    servers: ['lint', 'build'],
    rides: true,
    narrow: ['branch', 'exact'],
  },
  {
    id: '0000000000000003',
    scope: 'org',
    label: 'liftoff',
    servers: [],
    rides: true,
    org: 'waiting',
    narrow: ['repo', 'exact'],
  },
  { id: '0000000000000004', scope: 'org', label: 'gone', servers: [], rides: false, org: 'absent', narrow: [] },
];

const section = async (answers: Answers = {}, calls: Call[] = [], canChange = true) => {
  const client = scriptedClient({ [TRUST]: { items: ITEMS }, ...answers }, calls);
  mounted = await mountSettled(<McpTrustSection client={client} canChange={canChange} />);
  return mounted.container;
};

describe('DOM tests — Settings › MCP › Trusted repositories', () => {
  it('says what each approval covers in plain words, and which are not doing anything yet', async () => {
    const root = await section();

    expect(
      [...root.querySelectorAll('[data-mcp-trust-item]')].map(item => item.getAttribute('data-mcp-trust-item')),
    ).toEqual(['branch', 'repo', 'org', 'org']);
    const first = root.querySelector('[data-mcp-trust-item="branch"]') as HTMLElement;
    expect(first.querySelector('[data-mcp-trust-label]')?.textContent).toBe('github.com/liftoff/app');
    expect(first.querySelector('[data-mcp-trust-scope-text]')?.textContent).toBe(
      'Branch feature/x · approved servers run only where you approved them (feature/x)',
    );
    const repo = root.querySelector('[data-mcp-trust-item="repo"]') as HTMLElement;
    expect(repo.querySelector('[data-mcp-trust-scope-text]')?.textContent).toBe(
      'Every branch and worktree · approved servers also run on its other branches and worktrees',
    );
    expect(repo.querySelector('[data-mcp-trust-servers]')?.textContent).toBe('lint · build');
    expect(first.querySelector('[data-mcp-trust-state]')).toBeNull();
    const states = [...root.querySelectorAll('[data-mcp-trust-state]')].map(state => state.textContent);
    expect(states).toEqual([
      'Waiting for your confirm at the machine. Nothing runs on it yet.',
      'Not on your trusted organizations list, so it covers nothing.',
    ]);
    expect(text(root, '[data-mcp-trusted]')).toContain('A repository asks once');
  });

  it('narrows an approval to what it offers, and takes one back, reading the list again after each', async () => {
    const calls: Call[] = [];
    const root = await section({ [NARROW]: { changed: true }, [REVOKE]: { changed: true } }, calls);
    expect(
      [
        ...(root.querySelector('[data-mcp-trust-item="repo"]') as HTMLElement).querySelectorAll(
          '[data-mcp-trust-narrow]',
        ),
      ].map(button => button.textContent),
    ).toEqual(['Only the branch it was made on', 'Only where I approved it']);

    await click(root, '[data-mcp-trust-item="repo"] [data-mcp-trust-narrow="branch"]');
    expect(calls.find(call => call.route === NARROW)?.body).toEqual({ id: '0000000000000002', to: 'branch' });

    await click(root, '[data-mcp-trust-item="branch"] [data-mcp-trust-revoke]');
    expect(calls.find(call => call.route === REVOKE)?.body).toEqual({ id: '0000000000000001' });
    expect(calls.filter(call => call.route === TRUST)).toHaveLength(3);
  });

  it('says when a change was not saved, and reads the list again anyway', async () => {
    const calls: Call[] = [];
    const root = await section({ [REVOKE]: new DaemonCallError(404, 'mcp_trust_unknown', 'gone') }, calls);

    await click(root, '[data-mcp-trust-item="branch"] [data-mcp-trust-revoke]');

    expect(text(root, '[data-mcp-trust-note]')).toContain('That was not saved');
    expect(calls.filter(call => call.route === TRUST)).toHaveLength(2);
  });

  it('offers nothing to a caller who may not change settings, says so when nothing is trusted, and when the machine does not answer', async () => {
    const readOnly = await section({}, [], false);
    expect(readOnly.querySelector('[data-mcp-trust-revoke]')).toBeNull();
    await mounted?.unmount();

    const empty = await section({ [TRUST]: { items: [] } });
    expect(text(empty, '[data-mcp-trusted]')).toContain('You have not trusted any repository yet.');
    await mounted?.unmount();

    const failed = await section({ [TRUST]: new Error('down') });
    expect(text(failed, '[data-mcp-trust-failed]')).toBe('This machine did not say which repositories you trust.');
  });
});
