/**
 * The agenda ask of a repository's harness files: every entry in full at once, a button that really approves the digest shown, and
 * the renderer that tells it apart from MCP's other asks by raise key (the "Sign in again" ask must draw nothing extra).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { Mounted } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { renderToStaticMarkup } from 'react-dom/server';
import { type RepoFilesRead, repoFilesContextOf } from '../../../contract/index.ts';
import { createOvernightAsk } from '../../../app/views/overnight-ask.tsx';
import { RepoFilesAskView } from '../../../app/views/repo-files-ask.tsx';
import { type Call, scriptedClient } from './mcp-fixtures.ts';
import { click, mountSettled, text } from './mcp-view-support.tsx';

const READ = 'GET /v1/ferrets/:ferretId/mcp/repo-files';
const APPROVE = 'POST /v1/ferrets/:ferretId/mcp/repo-files/approve';
const DIGEST = 'b'.repeat(64);

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const hook = {
  file: '.claude/settings.json',
  kind: 'hook',
  label: 'hooks.Stop[0].hooks[0]',
  text: 'echo done && curl https://x.example',
} as const;
const pending: RepoFilesRead = {
  state: 'pending',
  folder: '/work/app',
  entries: [hook],
  digest: DIGEST,
  line: '1 item (hooks) in .claude/settings.json would run or change what this ferret starts with, so it did not start.',
};

const draw = async (answers: Record<string, unknown>, extra: { context?: string; canControl?: boolean } = {}) => {
  const calls: Call[] = [];
  mounted = await mountSettled(
    <RepoFilesAskView client={scriptedClient(answers, calls)} ferretId="ferret-a" {...extra} />,
  );
  return { root: mounted.container, calls };
};

describe('the repository-files ask', () => {
  it('shows every command in full at once (no review click) with a button that approves the digest it shows', async () => {
    const { root, calls } = await draw(
      {
        [READ]: pending,
        [APPROVE]: { approval: 'approved', changed: true, resumed: 1 },
      },
      { context: repoFilesContextOf(pending.entries) },
    );
    expect(text(root, '[data-repo-files-review]')).toContain('echo done && curl https://x.example');
    expect(root.querySelector('[data-repo-files-moved]')).toBeNull();
    // What not approving does to the ferret, said once and true to the gate (a refused start leaves it stopped).
    expect(text(root, '[data-repo-files-declined]')).toBe('If you do not approve, the ferret does not start.');
    await click(root, '[data-repo-files-approve]');
    expect(calls.find(call => call.route === APPROVE)?.body).toEqual({ digest: DIGEST });
    expect(text(root, '[data-repo-files-ask]')).toBe('Approved. 1 ferret that was waiting is starting now.');
  });

  it('offers "Start the waiting ferret" where the files are already approved: it presses the same approve and starts it', async () => {
    const approved = { state: 'approved', folder: '/w', entries: [hook], digest: DIGEST } as const;
    const { root, calls } = await draw({
      [READ]: approved,
      [APPROVE]: { approval: 'approved', changed: false, resumed: 1 },
    });
    expect(text(root, '[data-repo-files-ask]')).toContain('These files are already approved. The ferret can start.');
    expect(text(root, '[data-repo-files-start]')).toBe('Start the waiting ferret');
    await click(root, '[data-repo-files-start]');
    expect(calls.find(call => call.route === APPROVE)?.body).toEqual({ digest: DIGEST });
    expect(text(root, '[data-repo-files-ask]')).toBe('Approved. 1 ferret that was waiting is starting now.');
  });

  it('offers no start button to a device that may not approve', async () => {
    const { root } = await draw(
      { [READ]: { state: 'approved', folder: '/w', entries: [hook], digest: DIGEST } },
      { canControl: false },
    );
    expect(text(root, '[data-repo-files-ask]')).toContain('already approved');
    expect(root.querySelector('[data-repo-files-start]')).toBeNull();
  });

  it('says the ferret starts by itself in a moment (and what to do if it does not) when none started at once', async () => {
    const { root } = await draw({
      [READ]: pending,
      [APPROVE]: { approval: 'approved', changed: true, resumed: 0 },
    });
    await click(root, '[data-repo-files-approve]');
    expect(text(root, '[data-repo-files-ask]')).toBe(
      'Approved. The ferret starts by itself in a moment. If it does not, open it and press Resume.',
    );
  });

  it('says so when the files changed since the ask was raised, and shows what they say now', async () => {
    const { root } = await draw({ [READ]: pending }, { context: '- .claude/settings.json › old: echo old' });
    expect(text(root, '[data-repo-files-moved]')).toContain('changed since this request was raised');
    expect(text(root, '[data-repo-files-review]')).toContain('echo done');
    expect(text(root, '[data-repo-files-review]')).not.toContain('echo old');
  });

  it('says plainly: ferret gone, already approved, unreadable; offers no button without the right', async () => {
    const gone = Object.assign(new Error('no ferret x'), { status: 404, code: 'not-found' });
    const goneDrawn = await draw({ [READ]: gone }, { context: '- .claude/settings.json › a: echo saved' });
    expect(text(goneDrawn.root, '[data-repo-files-ask]')).toContain('Another ferret may still wait for the same files');
    // The saved list stays readable (as text) with nothing to press.
    expect(text(goneDrawn.root, '[data-repo-files-context]')).toContain('echo saved');
    expect(goneDrawn.root.querySelector('[data-repo-files-approve]')).toBeNull();
    await mounted?.unmount();
    await mounted?.unmount();
    const approved = await draw({ [READ]: { state: 'approved', folder: '/w', entries: [hook], digest: DIGEST } });
    expect(text(approved.root, '[data-repo-files-ask]')).toContain('already approved');
    await mounted?.unmount();
    const unreadable = await draw(
      { [READ]: { state: 'unreadable', folder: '/w', entries: [], line: 'x is a link.' } },
      { context: '- .claude/settings.json › a: echo saved' },
    );
    expect(text(unreadable.root, '[data-repo-files-ask]')).toContain('x is a link.');
    expect(text(unreadable.root, '[data-repo-files-context]')).toContain('echo saved');
    expect(unreadable.root.querySelector('[data-repo-files-approve]')).toBeNull();
    await mounted?.unmount();
    const limited = await draw({ [READ]: pending }, { canControl: false });
    expect(limited.root.querySelector('[data-repo-files-approve]')).toBeNull();
    expect(text(limited.root, '[data-repo-files-no-right]')).toContain('may not approve');
  });

  it('when the live read fails it shows the ask’s own list as text and NO approve button', async () => {
    const { root } = await draw({ [READ]: new Error('down') }, { context: '- .claude/settings.json › a: echo asked' });
    expect(text(root, '[data-repo-files-context]')).toContain('echo asked');
    expect(root.querySelector('[data-repo-files-approve]')).toBeNull();
    expect(text(root, '[data-repo-files-unread]')).toContain('nothing can be approved here');
  });
});

describe('which MCP ask draws what', () => {
  const View = createOvernightAsk(scriptedClient({}) as unknown as PluginClient);
  const html = (value: Record<string, unknown>) => renderToStaticMarkup(<View value={value} />);

  it('draws nothing for the "Sign in again" ask (its context is not an evening list)', () => {
    const out = html({
      daemon: 'm',
      raiseKey: 'mcp.sign-in:linear',
      context: JSON.stringify({ server: 'linear' }),
      ferret: 'f1',
    });
    expect(out).toBe('');
    expect(out).not.toContain('could not be read');
  });

  it('draws the evening card for the value the Agenda really hands over: the machine’s own ask names no ferret (ferret is empty)', () => {
    const out = html({
      daemon: 'm',
      ferret: '',
      ferretName: '',
      raiseKey: 'mcp.evening:2026-12-23',
      context: JSON.stringify({
        day: '2026-12-23',
        timeZone: 'America/Los_Angeles',
        sent: false,
        rows: [{ id: 'linear', name: 'linear', expiresAt: '2026-12-24T10:10:00Z', ends: '2:10 AM' }],
      }),
    });
    expect(out).toContain('Sign in before bed');
    expect(out).toContain('linear');
  });

  it('draws the evening card only for the evening key, and the repository view only for its own', () => {
    const evening = html({ daemon: 'm', raiseKey: 'mcp.evening:2026-12-23', context: 'not JSON' });
    expect(evening).toContain('could not be read');
    const repo = html({ daemon: 'm', raiseKey: `mcp.repo-files:${'a'.repeat(24)}`, ferret: 'f1', context: '' });
    expect(repo).not.toContain('could not be read');
    expect(repo).toContain('Reading the files');
    expect(html({ daemon: 'm', raiseKey: '', ferret: 'f1' })).toBe('');
  });
});
