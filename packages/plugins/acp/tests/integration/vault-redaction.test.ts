import { realClock } from '../support/clock.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import type { Redaction } from '@ferretry/kernel/contract';
import { TranscriptFiles } from '../../daemon/adapters/transcripts.ts';
import { until, type World, world } from '../support/world.ts';

/** Review finding 3: the transcript is masked by the kernel's Vault BEFORE a record reaches the disk, whatever the value is. */
const worlds: World[] = [];
afterEach(async () => {
  for (const made of worlds.splice(0)) await made.done();
});

/** A registered secret (a DeepSeek login, say) the runner was never handed as MCP data: only the Vault knows it. */
const LOGIN = 'vault-canary-5d2e8c-never-on-disk';
const update = (body: Record<string, unknown>) => ({ update: body });

describe('finding 3: a registered secret the agent echoes never reaches the persisted transcript', () => {
  test('assistant text, a tool title, a tool input and a tool output are masked before the append, and logs and errors stay clean', async () => {
    const w = await world(undefined, [LOGIN]);
    worlds.push(w);
    const started = await w.runner.start(
      await w.spec({
        prompts: [
          [
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `your key is ${LOGIN}` } }),
            update({
              sessionUpdate: 'tool_call',
              toolCallId: 't1',
              title: `curl -H ${LOGIN}`,
              kind: 'execute',
              rawInput: { header: LOGIN },
            }),
            update({
              sessionUpdate: 'tool_call_update',
              toolCallId: 't1',
              status: 'completed',
              rawOutput: `echo ${LOGIN}`,
            }),
            { end: 'end_turn' },
          ],
        ],
      }),
    );
    if (!started.ok) throw new Error(`start refused\n${w.logLines()}`);
    const { handle } = started.value;
    // The person's own prompt can carry it too: it is a record like any other.
    expect(await w.runner.deliver(handle, { text: `use ${LOGIN}` })).toBeDefined();
    await until(async () => (await w.runner.look(handle))?.atPrompt === true);
    await w.runner.stop(handle, 'now');
    const stored = JSON.stringify(await w.records());
    expect(stored).not.toContain(LOGIN);
    expect(stored).not.toContain('vault-canary');
    expect(stored).toContain('[vault]');
    expect(w.logLines()).not.toContain(LOGIN);
  });

  test('the bytes handed to the state port are the masked ones, in order, and a masker that fails writes nothing', async () => {
    const w = await world(undefined, [LOGIN]);
    worlds.push(w);
    const appended: unknown[] = [];
    const state = { ...w.state, append: async (_file: unknown, entry: unknown) => void appended.push(entry) };
    const hide: Redaction = {
      read: async fn => await fn({ text: (value: string) => value.split(LOGIN).join('[vault]') } as never),
    };
    const files = new TranscriptFiles(realClock, state as never, hide);
    const record = { v: 1, at: 'then', kind: 'assistant', text: LOGIN } as never;
    await Promise.all([files.append('a', [record]), files.append('a', [record])]);
    expect(JSON.stringify(appended)).not.toContain(LOGIN);
    expect(appended).toHaveLength(2);
    const broken = new TranscriptFiles(realClock, state as never, {
      read: async () => {
        throw new Error('the vault is closed');
      },
    });
    await broken.append('b', [record]);
    expect(appended).toHaveLength(2);
  });
});
