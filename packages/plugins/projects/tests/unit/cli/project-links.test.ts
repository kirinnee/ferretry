/** `fy project link`: a person changes it at once, a ferret asks (one request for both), and every refusal is one sentence. Made-up names only. */
import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '../../../contract/index.ts';
import { type AskedChange, type LinkGateway, ProjectLinker } from '../../../cli/lib/project-links.ts';
import { ProjectInputError } from '../../../cli/lib/project-controller.ts';

const GARDEN = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Garden',
  handle: 'garden',
  path: '/work/garden',
  accounts: ['a1'],
} as unknown as ProjectInfo;

const gateway = (
  more: Partial<{ runtime: string; runtimes: LinkGateway['runtimes']; accounts: LinkGateway['gitAccounts'] }> = {},
) => {
  const did: string[] = [];
  const asked: { changes: readonly AskedChange[]; why: string }[] = [];
  const g: LinkGateway = {
    runtimes:
      more.runtimes ??
      (async () => [
        { name: 'fern-main', words: 'Fern (acorn)' },
        { name: 'fern-spare', words: 'Fern spare' },
      ]),
    gitAccounts:
      more.accounts ??
      (async () => [
        { id: 'a1', name: 'acorn-bot' },
        { id: 'a2', name: 'birch-team' },
      ]),
    runtimeOf: async () => more.runtime,
    setRuntime: async (_project, runtime) => void did.push(`runtime ${runtime}`),
    setAccounts: async (_project, accounts) => void did.push(`accounts ${accounts.join(',')}`),
    ask: async (changes, why) => {
      asked.push({ changes, why });
      return 'Asked the owner to change a project.';
    },
  };
  return { g, did, asked };
};
const linker = (g: LinkGateway, inPane: boolean) => {
  const out: string[] = [];
  return { out, link: new ProjectLinker(g, text => out.push(text), inPane, 'fy') };
};
const refusal = async (act: () => Promise<unknown>): Promise<string> => {
  try {
    await act();
  } catch (error) {
    if (error instanceof ProjectInputError) return error.message;
    throw error;
  }
  throw new Error('expected a refusal');
};

describe('fy project link', () => {
  test('a person at the machine changes both at once, by names', async () => {
    const { g, did } = gateway();
    const { link, out } = linker(g, false);
    await link.link(GARDEN, { runtime: 'Fern (acorn)', git: ['birch-team', 'ACORN-BOT'] });
    expect(did).toEqual(['runtime fern-main', 'accounts a2,a1']);
    expect(out[0]).toContain('Garden now uses the runtime Fern (acorn) and the Git accounts birch-team, acorn-bot');
  });

  test('a ferret asks: ONE ask for both, with the reason, and nothing is written', async () => {
    const { g, did, asked } = gateway();
    const { link, out } = linker(g, true);
    await link.link(GARDEN, { runtime: 'fern-main', git: ['birch-team'], why: 'the garden work runs on that login' });
    expect(did).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.changes).toEqual([
      { path: `projects/${GARDEN.id}.yaml`, key: ['defaults', 'runtime'], value: 'fern-main' },
      { path: `projects/${GARDEN.id}.yaml`, key: ['accounts'], value: ['a2'] },
    ]);
    expect(out[0]).toContain('Asked the owner');
  });

  test('a ferret without a reason is told how to ask', async () => {
    const { g, asked } = gateway();
    const said = await refusal(async () => await linker(g, true).link.link(GARDEN, { runtime: 'fern-main', git: [] }));
    expect(said).toContain('--why');
    expect(asked).toHaveLength(0);
  });

  test('refusals: nothing named, an unknown runtime, an unknown or ambiguous account, an off plugin, and a link that stands already', async () => {
    const { g } = gateway({ runtime: 'fern-main' });
    const person = linker(g, false).link;
    expect(await refusal(async () => await person.link(GARDEN, { git: [] }))).toContain('nothing to change');
    expect(await refusal(async () => await person.link(GARDEN, { runtime: 'nope', git: [] }))).toContain(
      'no runtime "nope"',
    );
    expect(await refusal(async () => await person.link(GARDEN, { git: ['nobody'] }))).toContain(
      'no Git account "nobody"',
    );
    expect(
      await refusal(async () => await person.link(GARDEN, { runtime: 'fern-main', git: ['acorn-bot'] })),
    ).toContain('already uses');
    const off = gateway({ accounts: async () => undefined }).g;
    expect(await refusal(async () => await linker(off, false).link.link(GARDEN, { git: ['acorn-bot'] }))).toContain(
      'Git accounts is off',
    );
    const twin = gateway({
      accounts: async () => [
        { id: 'a1', name: 'acorn-bot' },
        { id: 'a3', name: 'acorn-bot' },
      ],
    }).g;
    expect(await refusal(async () => await linker(twin, false).link.link(GARDEN, { git: ['acorn-bot'] }))).toContain(
      'more than one',
    );
  });

  test('show: the runtime in its words and the Git accounts by names, a gone account said so', async () => {
    const { g } = gateway({ runtime: 'fern-main' });
    const { link } = linker(g, false);
    const links = await link.linksOf({ ...GARDEN, accounts: ['a2', 'gone'] } as ProjectInfo);
    expect(links).toEqual({ runtime: 'Fern (acorn)', gitAccounts: ['birch-team', 'an account that is gone'] });
    expect(link.linesOf(links)).toEqual([
      '  runtime: Fern (acorn)',
      '  Git accounts: birch-team, an account that is gone',
    ]);
    const none = await link.linksOf({ ...GARDEN, accounts: undefined } as ProjectInfo);
    expect(link.linesOf({ gitAccounts: none.gitAccounts })[0]).toContain('machine’s default');
  });
});
