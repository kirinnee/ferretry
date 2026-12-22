/**
 * EVERY REGISTERED HARNESS HAS A READER FOR THE LOG. The chat of every harness is drawn from the Ferret-tail's log, so a harness
 * that names no file, or names one nothing translates, shows a blank chat. This walks the harnesses the compiled plugins
 * register, boots each real half, plants a record the ACP runner could have written and asks it which file the Tail reads.
 * A new harness fails here until it has a row.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import { Harnesses, Runners, type TailFileHarness } from '../../../../ferrets/contract/index.ts';
import { FakeRunner } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { ACP_TRANSCRIPTS } from '../../../../../plugins/acp/contract/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { tailHalves } from '../../../src/generated/hosted.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { testHost } from '../../../testing/index.ts';

interface Readers {
  /** The format its file has when the ferret runs on the ACP runner. */
  readonly acp?: 'acp-v1' | 'ferretry-acp-v1';
  /** It writes a transcript of its own (a pane ferret), translated by the half of its own name. */
  readonly own?: true;
}

/**
 * The exceptions, said: antigravity's typed route writes no file anything reads (it shows nothing today either), and OpenCode's
 * pane reads its database, whose reader is a piece of its own.
 */
const READERS: Readonly<Record<string, Readers>> = {
  'claude-code': { own: true },
  codex: { own: true },
  copilot: { acp: 'acp-v1', own: true },
  kiro: { acp: 'acp-v1', own: true },
  opencode: { acp: 'acp-v1' },
  antigravity: { acp: 'acp-v1' },
  dsh: { acp: 'acp-v1' },
  'ferretry-free': { acp: 'ferretry-acp-v1' },
  'ferretry-strict': { acp: 'ferretry-acp-v1' },
};

const registered = daemonImplementations.flatMap(implementation =>
  (implementation.manifest.hooks?.takes ?? []).flatMap((take: { readonly hook: unknown }) =>
    take.hook === Harnesses && 'key' in take && typeof take.key === 'string'
      ? [{ key: take.key, plugin: implementation.manifest.id as string }]
      : [],
  ),
);

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const runners = implementDaemon(
  definePlugin({
    id: 'terminals',
    title: 'Terminals (fake)',
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
  }),
  { build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }) },
);

/** The harness object one plugin's real half registers under `key`. */
async function harnessOf(plugin: string, key: string) {
  let found: TailFileHarness | undefined;
  const half = real(plugin);
  const host = await testHost({
    plugins: [
      real('ferrets'),
      real('acp'),
      {
        ...half,
        build: ctx => {
          const built = half.build?.(ctx) as { hooks?: Record<string, unknown> };
          found = built.hooks?.[`harnesses:${key}`] as TailFileHarness;
          return built as never;
        },
      },
      runners,
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
    everyDirectory: true,
  });
  if (found === undefined) throw new Error(`${plugin} registered no harness ${key}`);
  return { host, harness: found };
}

const translatesOwn = (key: string) =>
  tailHalves.some(half => {
    // A half that is only a service (MCP in the Tail host) has no translator.
    const { translator, format } = half as { translator?: { harness: string }; format?: string };
    return format === undefined && translator?.harness === key;
  });
const formats = tailHalves.map(half => (half as { format?: string }).format);

describe('who reads what each harness writes', () => {
  test('every registered harness has a row, and no row is left over', () => {
    expect(registered.map(harness => harness.key).sort()).toEqual(Object.keys(READERS).sort());
  });

  for (const { key, plugin } of registered) {
    test(`${key}: its file and its translator`, async () => {
      const row = READERS[key] as Readers;
      if (row.own === true) expect(translatesOwn(key)).toBe(true);
      if (row.acp === undefined) return;
      expect(formats).toContain(row.acp);
      const { host, harness } = await harnessOf(plugin, key);
      host
        .state('acp')
        .plant(
          ACP_TRANSCRIPTS,
          `${JSON.stringify({ format: 1, v: 1, at: '2026-05-01T10:00:00.000Z', kind: 'user', text: 'hello' })}\n`,
          'F1.0123456789abcdef',
        );
      const file = await harness.tailFile?.('F1' as never);
      expect(file?.format).toBe(row.acp);
      expect(file?.file.endsWith('/transcripts/F1.0123456789abcdef.jsonl')).toBe(true);
    });
  }
});
