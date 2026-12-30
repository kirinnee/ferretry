import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '../../../../asks/contract/testing/v2.ts';
import { Harnesses, Runners } from '../../../../ferrets/contract/index.ts';
import type { HarnessHistoryFiles, HarnessHistorySource } from '../../../../ferrets/contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../ferrets/contract/testing/index.ts';
import { FakeGate, ownerStanding, StandInAdmission } from '../../../../gate/contract/testing/index.ts';
import { FakeVault } from '../../../../vault/contract/testing/index.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { daemonImplementations } from '../../../src/generated/plugins.ts';
import { testHost } from '../../../testing/index.ts';

/**
 * The preview's lines go the way of the list's lines: the lines of the last exchanges a conversation offers for "continue" are made from the
 * whole message, so a value the daemon knows is masked whole whatever its place in the line: before the cut, across the cut, or with a line
 * break inside it. The REAL Ferrets and Conversation halves (as the generated registry builds them) meet on a fake harness's history, and
 * the route is asked through the daemon's own composition. Fixture values only.
 */

const real = (id: string) => {
  const found = daemonImplementations.find(implementation => implementation.manifest.id === id);
  if (found === undefined) throw new Error(`the generated registry has no ${id} half`);
  return found;
};

const encoder = new TextEncoder();

/** A history tree the test writes to: a file is its bytes and a modification time. */
class Tree implements HarnessHistoryFiles {
  readonly files = new Map<string, { bytes: Uint8Array; modifiedMs: number }>();
  put(path: string, text: string): void {
    this.files.set(path, { bytes: encoder.encode(text), modifiedMs: 1_770_000_000_000 });
  }
  async entries(directory: string) {
    const prefix = directory === '' ? '' : `${directory}/`;
    const seen = new Map<string, { kind: 'file' | 'directory'; size: number; modifiedMs: number }>();
    for (const [path, file] of this.files) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      seen.set(
        rest.split('/')[0] as string,
        rest.includes('/')
          ? { kind: 'directory', size: 0, modifiedMs: file.modifiedMs }
          : { kind: 'file', size: file.bytes.length, modifiedMs: file.modifiedMs },
      );
    }
    return [...seen].map(([name, entry]) => ({ name, ...entry }));
  }
  async stat(path: string) {
    const file = this.files.get(path);
    return file === undefined ? undefined : { size: file.bytes.length, modifiedMs: file.modifiedMs };
  }
  async read(path: string, offset: number, length: number) {
    return this.files.get(path)?.bytes.slice(offset, offset + length);
  }
}

class HistoryHarness extends FakeHarness {
  constructor(readonly tree: Tree) {
    super();
  }
  async historySources(): Promise<readonly HarnessHistorySource[]> {
    return [{ kind: 'computer', label: 'owner', files: this.tree }];
  }
}

const harnessPlugin = (harness: FakeHarness) =>
  implementDaemon(
    definePlugin({
      id: 'claude-code',
      title: 'Claude Code (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
    }),
    { build: () => ({ hooks: { 'harnesses:claude-code': harness } }) },
  );
const runnerPlugin = (runner: FakeRunner) =>
  implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

const ID = '3b1a4a52-0000-4000-8000-00000000000a';
const AT = '2026-11-14T09:30:00.000Z';
// Made-up values, each a different place in a line.
const BEFORE = 'made-up-value-before-the-cut';
const ACROSS = 'made-up-value-across-the-280th-letter';
const BROKEN = 'made-up-value-with\nits-line-break-inside';
// The same kinds of place in the FERRET's own answers, and a value with a line break across the cut.
const ANSWER_ACROSS = 'made-up-answer-value-across-the-cut';
const BROKEN_ACROSS = 'made-up-value-broken\nacross-the-cut-too';

const record = (value: Record<string, unknown>) => `${JSON.stringify(value)}\n`;
const exchange = ([words, answer]: readonly [string, string]): string =>
  record({ type: 'user', cwd: '/work/a', timestamp: AT, message: { role: 'user', content: words } }) +
  record({ type: 'assistant', cwd: '/work/a', timestamp: AT, message: { role: 'assistant', content: answer } });

/** Four exchanges (the preview shows four): a person's message and the ferret's answer each. */
const EXCHANGES: readonly (readonly [string, string])[] = [
  [`control ${BEFORE} end`, 'ok'],
  [`${'a'.repeat(262)} ${ACROSS} tail`, 'ok'],
  [`before ${BROKEN} after`, `${'b'.repeat(264)} ${BROKEN_ACROSS} tail`],
  [`${'c'.repeat(262)} ${BROKEN_ACROSS} tail`, `${'d'.repeat(262)} ${ANSWER_ACROSS} tail`],
];

describe('the preview of a conversation to continue', () => {
  test('a value is masked whole in a line: before the 280th letter, across it and with a line break inside', async () => {
    const tree = new Tree();
    tree.put(`projects/-work-a/${ID}.jsonl`, EXCHANGES.map(exchange).join(''));
    const host = await testHost({
      plugins: [
        real('ferrets'),
        real('mailbox'),
        real('conversation'),
        real('agenda'),
        harnessPlugin(new HistoryHarness(tree)),
        runnerPlugin(new FakeRunner()),
      ],
      gate: new StandInAdmission(() => ownerStanding()),
      fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
      everyDirectory: true,
      secrets: [BEFORE, ACROSS, BROKEN, ANSWER_ACROSS, BROKEN_ACROSS],
    });
    // The listing makes the index read the history; it is asked until the conversation is in it (the clock is driven).
    let matched = 0;
    for (let tries = 0; tries < 40 && matched === 0; tries += 1) {
      const listed = await host.request('GET', '/v1/links/conversations');
      expect(listed.status).toBe(200);
      matched = listed.json<{ matched: number }>().matched;
      if (matched === 0) {
        await host.clock.advance(500);
        await host.settle();
        await Bun.sleep(25);
      }
    }
    expect(matched, 'the history of the fake harness is listed').toBeGreaterThan(0);
    const preview = await host.request('GET', `/v1/links/conversations/claude-code/${ID}/preview`);
    expect(preview.status).toBe(200);
    const said = preview.json<{ messages: readonly { role: string; text: string }[] }>().messages;
    // Both the person's messages and the ferret's own answers are lines of the preview.
    expect(said.map(message => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    const shown = said.map(message => message.text).join('\n');
    // No value, and no first or last part of one, is anywhere in the answer.
    for (const value of [BEFORE, ACROSS, BROKEN, ANSWER_ACROSS, BROKEN_ACROSS]) {
      // A value with a line break inside is no longer known once the break is folded: it is looked for in both spellings.
      if (value.includes('\n')) for (const half of value.split('\n')) expect(shown).not.toContain(half);
      for (const part of [value, value.slice(0, 12), value.slice(-12)]) expect(shown).not.toContain(part);
    }
    expect(preview.body).not.toContain('made-up-value');
  });
});
