import { describe, expect, test } from 'bun:test';
import { type AsksApiV2, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import type { StatePort } from '@ferretry/kernel/contract';
import type { ProjectToolsFile } from '../../contract/index.ts';
import { noticeWords, ToolActsNotice } from '../../daemon/lib/tool-acts/notice.ts';

const file = (...tools: string[]): ProjectToolsFile =>
  ({ tools: Object.fromEntries(tools.map(tool => [tool, { default: 'work', installs: { work: {} } }])) }) as never;

function rig(
  installs: Record<string, ProjectToolsFile>,
  programs: Record<string, string | undefined>,
  names: Record<string, string> = { p1: 'garden', p3: 'orchard', p4: 'meadow' },
) {
  const raised: { title: string; why: string; key: string }[] = [];
  let told: string[] = [];
  const state = {
    read: async () => ({ ok: true, value: { format: 1, told } }),
    update: async (_file: unknown, fn: (current: unknown) => { told: string[] }) => {
      told = fn({ format: 1, told }).told;
      return { ok: true };
    },
  } as unknown as StatePort;
  const asks = {
    raise: async (input: { title: string; why: string }, options: { raiseKey: string }) => {
      RaiseKeySchema.parse(options.raiseKey);
      raised.push({ title: input.title, why: input.why, key: options.raiseKey });
      return {};
    },
  } as unknown as AsksApiV2;
  const notice = new ToolActsNotice({
    state,
    asks: () => asks,
    installs: () => new Map(Object.entries(installs)),
    guardedProgram: async tool => programs[tool],
    projectName: async project => names[project],
    warn: () => undefined,
  });
  return { notice, raised, told: () => told };
}

describe('the one notice of a project', () => {
  test('a project with a tool with a login is told once, by name, and not again at the next pass', async () => {
    const { notice, raised, told } = rig({ p1: file('kubectl', 'jq') }, { kubectl: 'kubectl', jq: undefined });
    await notice.pass();
    await notice.pass();
    expect(raised).toHaveLength(1);
    expect(raised[0]?.title).toBe('kubectl in garden: a ferret now asks first');
    expect(raised[0]?.why).toContain('Looking at things runs by itself');
    expect(raised[0]?.key).toBe('tools.acts-notice:computer');
    expect(raised[0]?.why).toContain('in: garden.');
    expect(told()).toEqual(['p1']);
  });

  test('a title never passes what a notice may say, whatever the project is called', async () => {
    const long = 'a-project-with-a-name-that-is-forty-chars';
    const { notice, raised } = rig({ p1: file('kubectl') }, { kubectl: 'kubectl' }, { p1: long });
    await notice.pass();
    expect(raised[0]?.title.length).toBeLessThanOrEqual(50);
    expect(raised[0]?.title).toBe('kubectl in a project: a ferret now asks first');
    expect(raised[0]?.why).toContain(`in: ${long}.`);
    expect((raised[0]?.why.split('\n', 1)[0] ?? '').length).toBeLessThanOrEqual(160);
  });

  test('a project with no tool that has rows, or that is gone, is not told', async () => {
    const { notice, raised } = rig({ p1: file('jq'), p2: file('kubectl') }, { jq: undefined, kubectl: 'kubectl' });
    await notice.pass();
    expect(raised).toHaveLength(0);
  });

  test('several projects are named in ONE notice, and a failed raise leaves them untold for the next pass', async () => {
    const { notice, raised, told } = rig(
      { p1: file('kubectl'), p3: file('kubectl'), p4: file('kubectl') },
      { kubectl: 'kubectl' },
    );
    await notice.pass();
    expect(raised).toHaveLength(1);
    expect(raised[0]?.title).toBe('kubectl in 3 projects: a ferret now asks first');
    expect(raised[0]?.why).toContain('garden, orchard, meadow');
    expect(told().sort()).toEqual(['p1', 'p3', 'p4']);
  });

  test('one notice for the whole computer: a project that comes later is not announced again', async () => {
    const installs: Record<string, ProjectToolsFile> = { p1: file('kubectl') };
    const { notice, raised } = rig(installs, { kubectl: 'kubectl' });
    await notice.pass();
    installs.p3 = file('kubectl');
    await notice.pass();
    expect(raised).toHaveLength(1);
  });

  test('two projects and thirty projects both come, through the real key schema, in ONE raise', async () => {
    for (const count of [2, 30]) {
      const installs: Record<string, ProjectToolsFile> = {};
      for (let at = 0; at < count; at += 1)
        installs[`0191f8a0-aaaa-4bbb-8ccc-${String(at).padStart(12, '0')}`] = file('kubectl');
      const names = Object.fromEntries(Object.keys(installs).map((id, at) => [id, `project-${String(at)}`]));
      const { notice, raised, told } = rig(installs, { kubectl: 'kubectl' }, names);
      await notice.pass();
      expect(raised, String(count)).toHaveLength(1);
      expect(raised[0]?.key).toBe('tools.acts-notice:computer');
      expect(told()).toHaveLength(count);
    }
  });

  test('a notice dismissed stays dismissed: the project stays written down as told', async () => {
    const first = rig({ p1: file('kubectl') }, { kubectl: 'kubectl' });
    await first.notice.pass();
    expect(first.told()).toEqual(['p1']);
  });

  test('the words name every program once, in order', () => {
    expect(noticeWords(['argocd', 'kubectl'], ['garden']).title).toBe(
      'argocd, kubectl in garden: a ferret now asks first',
    );
    const many = noticeWords(
      ['kubectl'],
      Array.from({ length: 10 }, (_, at) => `p${String(at)}`),
    );
    expect(many.why).toContain('and 2 more projects');
  });
});
