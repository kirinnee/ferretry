import { afterEach, describe, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { readJournal } from '../../agent/core/journal.ts';
import { type AgentIo, RpcPeer } from '../../agent/core/rpc.ts';
import { cleanup, fakeModel, fakeTools, say, world, type World } from '../support/agent-world.ts';

const worlds: World[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.finish().catch(() => undefined);
  for (const dir of homes.splice(0)) cleanup(dir);
});

describe('a note a tool leaves after the session opened', () => {
  it('is journaled and sent at once, not held back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fyh-edges-'));
    homes.push(dir);
    let later: ((text: string) => void) | undefined;
    const host = fakeTools([], async () => ({ ok: true, text: '' }));
    const w = world({
      home: dir,
      model: fakeModel([say('x')]),
      tools: host,
      openTools: async ({ note }) => {
        later = note;
        return { host, dispose: async () => undefined };
      },
    });
    worlds.push(w);
    await w.call('initialize', {});
    await w.call('session/new', { cwd: '/work', mcpServers: [] });
    await Bun.sleep(5);
    later?.('a server dropped');
    const events = readJournal(join(dir, 'sessions', 'sess-1', 'journal.jsonl')).events;
    should(events.at(-1)).containEql({ kind: 'note', text: 'a server dropped' });
  });
});

describe('input closed', () => {
  it('survives a handler that fails while closing, and says so on the log', async () => {
    const logged: string[] = [];
    let closeInput: (() => void) | undefined;
    const io: AgentIo = {
      lines: {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<string>>(resolve => {
              closeInput = () => resolve({ value: undefined, done: true });
            }),
        }),
      },
      write: () => undefined,
      log: text => void logged.push(text),
    };
    const peer = new RpcPeer(io);
    const run = peer.run({
      request: async () => ({}),
      notification: () => undefined,
      inputClosed: () => {
        throw new Error('boom');
      },
    });
    await Bun.sleep(5);
    closeInput?.();
    await run;
    should(logged).eql(['closing the sessions failed']);
  });
});
