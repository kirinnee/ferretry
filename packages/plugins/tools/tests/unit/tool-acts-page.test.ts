import { describe, expect, test } from 'bun:test';
import type { ProjectToolsFile } from '../../contract/index.ts';
import type { Grant } from '../../contract/tool-acts/grants.ts';
import { ToolActsPage } from '../../daemon/lib/tool-acts/page-service.ts';
import type { InstallFiles, KnownProject } from '../../daemon/lib/ports.ts';

const PROJECT = { id: 'p1', name: 'garden', path: '/w/garden' } as KnownProject;
const INSTALL = { secrets: {}, signIn: 'ok', addedAt: '2026-12-28T00:00:00.000Z' } as never;
const file = (acts?: Record<string, string>): ProjectToolsFile =>
  ({
    tools: {
      kubectl: {
        default: 'work',
        installs: { work: { ...(INSTALL as object), ...(acts === undefined ? {} : { acts }) } },
      },
      jq: { default: 'work', installs: { work: INSTALL } },
    },
  }) as never;

function rig(initial: ProjectToolsFile, held = false) {
  let current = initial;
  const writes: ProjectToolsFile[] = [];
  const installs: InstallFiles = {
    all: () => new Map([[PROJECT.id, current]]),
    etag: async () => 'e1',
    held: () => held,
    write: async (_project, next) => {
      writes.push(next as ProjectToolsFile);
      if (next !== undefined) current = next;
      return { kind: 'written' } as never;
    },
    onChange: () => () => undefined,
  };
  const grants: Grant[] = [
    {
      id: 'g1',
      project: 'p1',
      tool: 'kubectl',
      install: 'work',
      kind: 'change',
      target: 'prod.example:6443/garden',
      scope: 'project',
      left: 2,
      at: 1,
    },
    {
      id: 'g2',
      project: 'other',
      tool: 'kubectl',
      install: 'work',
      kind: 'look',
      target: 'x/y',
      scope: 'project',
      left: 1,
      at: 1,
    },
  ];
  const withdrawn: string[] = [];
  const page = new ToolActsPage({
    installs,
    project: async () => PROJECT,
    programOf: async tool => (tool === 'kubectl' ? 'kubectl' : 'jq'),
    grants: {
      list: async () => grants,
      withdraw: async id => {
        withdrawn.push(id);
        return true;
      },
    },
    nowMs: () => 1_000,
    nameOf: async () => 'pump-watcher',
  });
  return { page, writes, withdrawn };
}

describe('the Tools page: rows of a tool with a login', () => {
  test("only the installs whose program has rows are listed, each row at its value, and only this project's yes", async () => {
    const { page } = rig(file({ change: 'off' }));
    const answer = await page.rows();
    expect(answer.installs).toHaveLength(1);
    const [only] = answer.installs;
    expect(only?.tool).toBe('kubectl');
    expect(only?.rows.map(row => [row.kind, row.setting])).toEqual([
      ['look', 'on'],
      ['change', 'off'],
      ['unknown', 'ask'],
      ['keys', 'ask'],
      ['delete', 'ask'],
    ]);
    expect(only?.rows.find(row => row.kind === 'keys')?.choices).toEqual(['off', 'ask']);
    expect(only?.rows.find(row => row.kind === 'look')?.choices).toEqual(['off', 'ask', 'on']);
    expect(only?.allowed.map(item => item.id)).toEqual(['g1']);
    expect(only?.allowed[0]?.text).toContain('Changes on');
    expect(only?.allowed[0]?.text).toContain('2\u00a0times\u00a0left');
    expect(answer.scope).toContain('only what runs through its tools');
  });

  test('a row is set by one write of the file, and put back to its start value it leaves the file', async () => {
    const { page, writes } = rig(file());
    expect(await page.set({ tool: 'kubectl', install: 'work', kind: 'look', setting: 'off' })).toEqual({ ok: true });
    const first = writes[0]?.tools.kubectl?.installs.work as { acts?: object } | undefined;
    expect(first?.acts).toEqual({ look: 'off' });
    expect(await page.set({ tool: 'kubectl', install: 'work', kind: 'look', setting: 'on' })).toEqual({ ok: true });
    const back = writes[1]?.tools.kubectl?.installs.work;
    expect(back !== undefined && 'acts' in back).toBe(false);
  });

  test('On is refused for keys, deletes and an unknown word, a tool with no rows has none to set, and a file waiting for the owner is not written over', async () => {
    const { page, writes } = rig(file());
    await expect(page.set({ tool: 'kubectl', install: 'work', kind: 'keys', setting: 'on' })).rejects.toThrow(
      'cannot be set to On',
    );
    await expect(page.set({ tool: 'jq', install: 'work', kind: 'look', setting: 'off' })).rejects.toThrow(
      'has no rows',
    );
    await expect(page.set({ tool: 'kubectl', install: 'nope', kind: 'look', setting: 'off' })).rejects.toThrow(
      'is not installed',
    );
    expect(writes).toHaveLength(0);
    const waiting = rig(file(), true);
    await expect(waiting.page.set({ tool: 'kubectl', install: 'work', kind: 'look', setting: 'off' })).rejects.toThrow(
      'waiting for the owner',
    );
  });

  test('Take back withdraws the yes by its id', async () => {
    const { page, withdrawn } = rig(file());
    expect(await page.takeBack('g1')).toBe(true);
    expect(withdrawn).toEqual(['g1']);
  });
});
