/**
 * HOW BIG THE ANSWER IS when the first page asks for the newest few rows (`ferrets.doing`): measured through the real daemon half on
 * a test host, over a log of working-session-sized records (long messages, tool inputs, 3 KB tool results), for max 3, 5, 6 and 10,
 * and that the page's own reader finds a line in the answer. The numbers are printed so a report can quote them.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { TailBefore, TailRecord } from '@ferretry/core-ferrets/contract';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import { doingOfRows } from '../../../../app/doing/ferret-doing.ts';
import { readConversationRows } from '../../../../app/chat/conversation-rows.ts';
import { CONVERSATION_STATE } from '../../../../contract/index.ts';
import daemon from '../../../../daemon/index.ts';
import { memoryStatePort } from '../../../support/state.ts';
import { record } from './support.ts';

const words = (n: number): string => 'word '.repeat(n).trim();

/** A working session: a person's message, a long answer, then a run of tools with big results, over and over. */
const session = (): TailRecord[] => {
  const out: TailRecord[] = [];
  let seq = 0;
  const add = (more: Partial<TailRecord>): void => {
    seq += 1;
    out.push(record(seq, more));
  };
  for (let turn = 0; turn < 8; turn += 1) {
    add({ kind: 'user', text: words(40) });
    add({ kind: 'assistant-text', text: `Reading the ledger export module.\n${words(110)}` });
    for (let tool = 0; tool < 4; tool += 1) {
      add({
        kind: 'tool-call',
        tool: { name: 'Bash', id: `c${seq}` },
        text: JSON.stringify({ command: `rg -n "export" packages/ledger/src ${words(30)}`, description: words(8) }),
      });
      add({ kind: 'tool-result', tool: { name: 'Bash', id: `c${seq - 1}` }, text: words(600) });
    }
  }
  add({ kind: 'assistant-text', text: `Rebuilding the export now.\n${words(80)}` });
  return out;
};

async function machine() {
  const all = session();
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1') });
  Object.assign(ferrets, {
    tailPage: async (_f: string, before: TailBefore | undefined, max: number) => {
      const below = all.filter(item => before === undefined || ('seq' in before && item.version.seq < before.seq));
      return {
        ok: true,
        value: {
          records: below.slice(-max),
          below: below.length > max ? 'more' : 'start',
          head: { epoch: 1, seq: all.length },
        },
      };
    },
  });
  const implementation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) => {
      const build = daemon.build;
      if (build === undefined) throw new Error('the conversation daemon half has no build');
      return build({ ...ctx, kernel: { ...ctx.kernel, state: memoryStatePort(CONVERSATION_STATE) } });
    },
  } as typeof daemon;
  return testHost({
    plugins: [implementation],
    fakes: { mailbox: new FakeMailbox(), ferrets, asks: new StubAsksV2() },
    clock: fixedClock('2026-12-23T09:00:00Z'),
    secrets: [],
  });
}

describe('the newest page the first page reads', () => {
  test('its size for max 3, 5, 6 and 10, and a line found in each', async () => {
    const host = await machine();
    const sizes: Record<string, number> = {};
    for (const max of [3, 5, 6, 10]) {
      const response = await host.request('GET', '/v1/ferrets/f1/conversation-rows', {
        as: owner(),
        query: { max: String(max) },
      });
      expect(response.status).toBe(200);
      const text = JSON.stringify(response.json());
      sizes[`max ${String(max)}`] = text.length;
      const rows = readConversationRows(response.json<{ rows: unknown }>().rows);
      expect(rows).toHaveLength(max);
      expect(doingOfRows(rows ?? [])).toBe('Rebuilding the export now.');
    }
    console.info(`answer bytes: ${JSON.stringify(sizes)}`);
    expect(sizes['max 5']).toBeLessThan(16 * 1024);
  });
});
