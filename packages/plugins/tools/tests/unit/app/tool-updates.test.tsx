import { describe, expect, it } from 'bun:test';
import { mount, must } from '@ferretry/app/testing';
import type { ToolUpdateRow, ToolUpdatesAnswer } from '../../../contract/index.ts';
import { ToolUpdates } from '../../../app/features/tool-updates.tsx';
import { updateView } from '../../../app/lib/tools-model.ts';
import { type Call, click, PROJECT, recordingClient, settle } from './support.tsx';

const REV = 'a'.repeat(40);
const row = (over: Partial<ToolUpdateRow> = {}): ToolUpdateRow => ({
  project: { id: PROJECT, name: 'ferretry' },
  tool: 'jq',
  version: '1.7.1',
  ...over,
});
const offered = row({ next: { version: '1.8.0', rev: REV } });
const updated = row({ version: '1.8.0', pinned: REV, undo: { version: '1.7.1' } });
const moved = { project: { id: PROJECT, name: 'ferretry' }, tool: 'jq' };

const group = async (rows: () => ToolUpdatesAnswer, post: (call: Call) => unknown = () => moved) => {
  const recorded = recordingClient(call => (call.route === 'GET /v1/tools/updates' ? rows() : post(call)));
  const view = await mount(
    <ToolUpdates client={recorded.client} project={PROJECT} titleOf={name => name.toUpperCase()} />,
  );
  await settle();
  const button = (words: string) => [...view.container.querySelectorAll('button')].find(b => b.textContent === words);
  const text = () => view.container.textContent ?? '';
  const posts = () => recorded.calls.filter(call => call.route.startsWith('POST'));
  return { ...recorded, view, button, text, posts };
};

describe('an update row in words', () => {
  it('offers the newer version, and keeps undo beside it after an earlier update', () => {
    expect(updateView(offered)).toMatchObject({
      badge: { words: 'Update available' },
      lines: ['1.7.1 → 1.8.0', 'Only the program changes. Secrets and sign-in stay.'],
      update: true,
      undo: false,
    });
    expect(updateView({ ...updated, next: { version: '1.9.0', rev: REV } }).lines.at(-1)).toBe(
      'Undo goes back to 1.7.1.',
    );
    expect(updateView(updated)).toMatchObject({ lines: ['Now 1.8.0, was 1.7.1.'], undo: true, update: false });
  });

  it('says what is building or did not build, and what still runs', () => {
    expect(updateView({ ...updated, build: { state: 'building' } })).toMatchObject({
      lines: ['1.8.0 is building. 1.7.1 runs until it is ready.'],
      undo: true,
      retry: false,
    });
    expect(updateView({ ...updated, build: { state: 'failed', sentence: 'nix said no' } })).toMatchObject({
      badge: { tone: 'err' },
      lines: ['1.8.0 did not build. 1.7.1 still runs.', 'Nix said no'],
      retry: true,
      undo: true,
    });
  });

  it('copes with a version nix could not read', () => {
    const unknown = row({ pinned: REV });
    delete (unknown as { version?: string }).version;
    expect(updateView({ ...unknown, build: { state: 'building' } }).lines).toEqual([
      'the current version is building.',
    ]);
    expect(updateView({ ...unknown, build: { state: 'failed', sentence: 's' } }).lines[0]).toBe(
      'the current version did not build.',
    );
  });

  it('shows a press at once, a held change and a refusal', () => {
    expect(updateView(offered, { state: 'going', kind: 'update' }).lines).toEqual([
      'Fetching 1.8.0. This can take a minute.',
    ]);
    expect(updateView(updated, { state: 'going', kind: 'undo' })).toMatchObject({
      badge: { words: 'Undoing…' },
      lines: ['Going back to 1.7.1.'],
    });
    expect(updateView(offered, { state: 'held', kind: 'update', words: 'waits for you' })).toMatchObject({
      lines: ['waits for you'],
      update: false,
    });
    expect(updateView(offered, { state: 'failed', kind: 'update', words: 'no' })).toMatchObject({
      update: true,
      lines: expect.arrayContaining(['That did not work: no']),
    });
  });
});

describe('the Updates group', () => {
  it('draws nothing when there is nothing to update or undo', async () => {
    const page = await group(() => ({ rows: [row()] }));
    expect(page.text()).toBe('');
    expect(page.calls[0]).toMatchObject({ query: { project: PROJECT }, quiet: true });
    await page.view.unmount();
  });

  it('updates to the revision shown, saying so at once, and draws the new state', async () => {
    let now: ToolUpdatesAnswer = { rows: [offered] };
    let release: (value: unknown) => void = () => undefined;
    const page = await group(
      () => now,
      () => new Promise(resolve => (release = resolve)),
    );
    expect(page.text()).toContain('JQ');
    await click(page.button('Update'), 'update');
    expect(page.text()).toContain('Updating…');
    expect(page.button('Update')).toBeUndefined();
    now = { rows: [{ ...updated, build: { state: 'building' } }] };
    release(moved);
    await settle();
    expect(page.text()).toContain('1.8.0 is building. 1.7.1 runs until it is ready.');
    expect(page.posts()[0]).toMatchObject({
      route: 'POST /v1/tools/update',
      body: { project: PROJECT, tool: 'jq', to: REV },
    });
    expect(page.posts()[0]?.quiet).toBeUndefined();
    await page.view.unmount();
  });

  it('tries a failed build again with the pinned revision, and undoes', async () => {
    const page = await group(() => ({
      rows: [{ ...updated, build: { state: 'failed', sentence: 'nix said no' } }],
    }));
    await click(page.button('Try again'), 'try again');
    await click(page.button('Undo'), 'undo');
    expect(page.posts().map(call => [call.route, call.body])).toEqual([
      ['POST /v1/tools/update', { project: PROJECT, tool: 'jq', to: REV }],
      ['POST /v1/tools/undo', { project: PROJECT, tool: 'jq' }],
    ]);
    await page.view.unmount();
  });

  it('says a change the daemon held, and one it refused', async () => {
    let answer: unknown = { held: true, sentence: 'the change waits for you' };
    const held = await group(
      () => ({ rows: [offered] }),
      () => answer,
    );
    await click(held.button('Update'), 'update');
    expect(held.text()).toContain('the change waits for you');
    await held.view.unmount();

    answer = new Error('the Nix list has moved');
    const refused = await group(
      () => ({ rows: [offered] }),
      () => answer,
    );
    await click(refused.button('Update'), 'update');
    expect(refused.text()).toContain('That did not work: the Nix list has moved');
    expect(must(refused.button('Update') ?? null, 'update stays')).toBeTruthy();
    await refused.view.unmount();
  });

  it('says when newer versions could not be looked for, and keeps quiet when nothing can be read', async () => {
    const offline = await group(() => ({ rows: [], unavailable: 'offline' }));
    expect(offline.text()).toContain('Could not look for newer versions: offline');
    await offline.view.unmount();
    const broken = await group(() => {
      throw new Error('no');
    });
    expect(broken.text()).toBe('');
    await broken.view.unmount();
  });
});
