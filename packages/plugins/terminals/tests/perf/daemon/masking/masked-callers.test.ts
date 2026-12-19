import { describe, expect, it } from 'bun:test';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import type { RedactionScope } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { SurfaceControl } from '../../../../daemon/lib/agent-tools/control.ts';
import { type TerminalToolPorts, TerminalToolService } from '../../../../daemon/lib/agent-tools/service.ts';
import type { AgentToolCaller } from '../../../../daemon/lib/agent-tools/types.ts';
import { maskedScreen } from '../../../../daemon/lib/tmux/screen-mask.ts';
import { redactorOf } from '../../../../daemon/processes.ts';
import { RESULT_TEXT_MAX, tailOfResult } from '../../../../daemon/lib/session/processes/service.ts';
import {
  claudeWrapper,
  HARNESS_PID,
  HARNESS_ROW,
  idOf,
  MCP_ROW,
  NOW,
  processWorld,
  rowOf,
  SESSION,
  taskFile,
  toolCall,
  toolResult,
} from '../../../unit/daemon/session/processes/support.ts';
import { slicedScope } from '../../../support/sliced-scope.ts';

/**
 * CORE-4c-1: every text a Terminals caller masks that can pass 64 KiB goes through the scope's sliced `textAsync`. Each
 * caller gets (a) a test that the async answer EQUALS the old synchronous one on a text with a planted secret, and (b) a
 * perf test (M) that the main thread is never held over 60 ms at a stretch on the caller's real worst case. The scope is
 * a stand-in that slices like the Vault's (see `support/sliced-scope.ts`), so (b) measures the caller's own passes.
 */
const SECRET = 'sk-ant-api03-Zq8vR2mXk9LpT4wYb7NcHd3FjS6gAe1UoIx';
const SECRETS = { TOKEN: SECRET };
const BOUND_MS = 60;
/** A scope whose synchronous scan holds the thread as the Vault's does on a flood (G: 120 ms per MiB; M, CORE-4b: 98-152). */
const COSTLY = { msPerMiB: 120 } as const;

/** `size` characters of ordinary output with the secret planted every `every` characters. */
const planted = (size: number, every = 997): string => {
  const line = 'compiled module ok -- line of ordinary build output\n';
  let text = '';
  while (text.length < size) text += text.length % every < line.length ? `token=${SECRET} ${line}` : line;
  return text.slice(0, size);
};

const lastBytes = (text: string, size: number): string => text.slice(Math.max(0, text.length - size));

describe('the processes tab masks a recorded result, an output chunk and a command line asynchronously', () => {
  const shell = (command: string) =>
    rowOf({ pid: 200, ppid: HARNESS_PID, argv: claudeWrapper(command), stdout: taskFile('t200') });

  const worldWith = (scope: RedactionScope) => {
    const world = processWorld({ redaction: redactorOf(async work => await work(scope)) });
    return world;
  };

  const readResult = async (scope: RedactionScope, result: string, after?: number) => {
    const world = worldWith(scope);
    world.transcript.events = [
      toolCall('c1', { command: 'bun test' }),
      toolResult('c1', result, { timestamp: new Date(NOW).toISOString() }),
    ];
    world.tree.rows = [HARNESS_ROW, MCP_ROW, shell('bun test')];
    await world.service.list(SESSION);
    world.tree.rows = [HARNESS_ROW, MCP_ROW];
    return await world.service.output(SESSION, idOf(shell('bun test')), after);
  };

  it('a recorded result masks to what the synchronous scope gave, the secret gone', async () => {
    const result = planted(120_000);
    const scope = slicedScope(SECRETS);
    const output = await readResult(scope, result);
    expect(output.source).toBe('transcript');
    expect(output.text).toBe(scope.text(result));
    expect(output.text.includes(SECRET)).toBe(false);
    expect(scope.asyncCalls).toBeGreaterThan(0);
  });

  it("a result without textAsync is still masked, by the scope's own text", async () => {
    const result = planted(50_000);
    const scope = slicedScope(SECRETS, { async: false });
    const output = await readResult(scope, result);
    expect(output.text).toBe(slicedScope(SECRETS).text(result));
  });

  it(`a recorded result over ${RESULT_TEXT_MAX} characters keeps its tail from a line boundary, masked`, async () => {
    const result = planted(RESULT_TEXT_MAX + 70_000);
    const kept = tailOfResult(result);
    expect(kept.length).toBeLessThanOrEqual(RESULT_TEXT_MAX);
    expect(kept.startsWith('\n')).toBe(false);
    expect(result.endsWith(kept)).toBe(true);
    expect(result.charAt(result.length - kept.length - 1)).toBe('\n');
    expect(tailOfResult(`${'a'.repeat(RESULT_TEXT_MAX + 5)}`)).toBe('');
    const scope = slicedScope(SECRETS);
    const output = await readResult(scope, result);
    const expected = scope.text(kept);
    expect(output.size).toBe(new TextEncoder().encode(expected).byteLength);
    expect(output.text).toBe(lastBytes(expected, output.text.length));
    expect(output.text.includes(SECRET)).toBe(false);
  });

  it('a secret straddling the cut of a long result never shows, whole or in part', async () => {
    // The secret begins 10 characters before the cut, so the cut passes through it.
    const total = RESULT_TEXT_MAX + 5_000;
    const cutAt = total - RESULT_TEXT_MAX;
    const before = 'x'.repeat(cutAt - 10);
    const result = `${before}${SECRET} still the same line\nsecond line stays\n${'y'.repeat(total - before.length - SECRET.length - 40)}\n`;
    // What the scope is handed is what was kept of the raw text: it must hold no piece of the cut secret at all.
    const scope = slicedScope(SECRETS);
    const handed: string[] = [];
    const inner = scope.textAsync?.bind(scope);
    await readResult(
      { ...scope, textAsync: async (text: string) => (handed.push(text), (await inner?.(text)) ?? text) },
      result,
    );
    const bigs = handed.filter(text => text.length > 100_000);
    const raw = bigs[0] ?? '';
    expect(bigs.length).toBe(1);
    for (let at = 0; at + 8 <= SECRET.length; at += 1) expect(raw.includes(SECRET.slice(at, at + 8))).toBe(false);
    expect(raw.startsWith('second line stays\n')).toBe(true);
  });

  it('a command line over the scrub limit is masked, cut after, and said to be truncated', async () => {
    const world = worldWith(slicedScope(SECRETS));
    const command = `echo ${SECRET} ${'x'.repeat(200_000)}`;
    world.tree.rows = [HARNESS_ROW, MCP_ROW, rowOf({ pid: 200, ppid: HARNESS_PID, argv: command })];
    const list = await world.service.list(SESSION);
    const row = list.processes.find(item => item.pid === 200);
    expect(row?.command.includes(SECRET)).toBe(false);
    expect(row?.command.startsWith('echo [redacted:TOKEN] ')).toBe(true);
    expect(row?.commandTruncated).toBe(true);
  });

  it(`worst case (M): a ${RESULT_TEXT_MAX}-character result with a secret every 997 characters never holds the thread over ${BOUND_MS} ms`, async () => {
    const result = planted(RESULT_TEXT_MAX + 200_000);
    const scope = slicedScope(SECRETS);
    await readResult(scope, planted(20_000)); // warm
    const { gaps, total, ticks } = await gapsOfRepeated(
      async () => await readResult(slicedScope(SECRETS, COSTLY), result),
    );
    console.log(
      `processes result ${RESULT_TEXT_MAX} chars: ${describeGaps(gaps, BOUND_MS)}, total ${total.toFixed(0)} ms, ${ticks} ticks`,
    );
    expect(ticks).toBeGreaterThan(10);
    expect(holdProblems(gaps, BOUND_MS)).toEqual([]);
  }, 60_000);

  it(`worst case (M): 12 command lines of 64 KiB and 256 KiB of output never hold the thread over ${BOUND_MS} ms`, async () => {
    const world = worldWith(slicedScope(SECRETS, COSTLY));
    const rows = Array.from({ length: 12 }, (_, index) =>
      rowOf({
        pid: 300 + index,
        ppid: HARNESS_PID,
        argv: `echo ${SECRET} ${'y'.repeat(64 * 1024)}`,
        stdout: taskFile(`t${300 + index}`),
      }),
    );
    world.tree.rows = [HARNESS_ROW, MCP_ROW, ...rows];
    world.files.put(`/tmp/claude-1000/proj/session/tasks/t300.output`, planted(256 * 1024));
    await world.service.list(SESSION);
    const { gaps, total } = await gapsOfRepeated(async () => {
      await world.service.list(SESSION);
      await world.service.output(SESSION, idOf(rows[0] as never), undefined);
    });
    console.log(`processes cmdlines + 256 KiB output: ${describeGaps(gaps, BOUND_MS)}, total ${total.toFixed(0)} ms`);
    expect(holdProblems(gaps, BOUND_MS)).toEqual([]);
  }, 60_000);
});

describe('the screen mask puts the final marker pass through textAsync', () => {
  const screen = (rows: number, columns: number): string =>
    Array.from({ length: rows }, (_, row) =>
      (row % 40 === 0 ? `key ${SECRET} ` : `output row ${row} `).padEnd(columns, '.'),
    ).join('\n');

  it('answers exactly what the synchronous scope answered, the secret marked', async () => {
    const text = screen(300, 120);
    const sync = await maskedScreen(slicedScope(SECRETS, { async: false }), text);
    const scope = slicedScope(SECRETS);
    const sliced = await maskedScreen(scope, text);
    expect(sliced).toBe(sync);
    expect(sliced.includes(SECRET)).toBe(false);
    expect(scope.asyncCalls).toBe(1);
  });

  it(`worst case (M): a 262,144-character screen never holds the thread over ${BOUND_MS} ms`, async () => {
    const text = screen(1_400, 200).slice(0, 262_144);
    expect(text.length).toBe(262_144);
    await maskedScreen(slicedScope(SECRETS), text.slice(0, 20_000)); // warm
    const { gaps, total, ticks } = await gapsOfRepeated(
      async () => await maskedScreen(slicedScope(SECRETS, COSTLY), text, async () => await Bun.sleep(0)),
    );
    console.log(
      `screen-mask 262,144 chars: ${describeGaps(gaps, BOUND_MS)}, total ${total.toFixed(0)} ms, ${ticks} ticks`,
    );
    expect(holdProblems(gaps, BOUND_MS)).toEqual([]);
  }, 60_000);
});

describe('terminal.read and terminal.wait mask through textAsync, and a wait masks once per changed screen', () => {
  const agent: AgentToolCaller = { kind: 'agent', sessionId: 'f-1', name: 'Hadi' };

  const toolsOver = (scope: RedactionScope, screens: () => string) => {
    let now = 1_000_000;
    const control = new SurfaceControl({ publish: async () => undefined, history: async () => [] }, { now: () => now });
    const ports = {
      terminals: {
        list: async () =>
          ({
            terminals: [{ id: 't-1', name: 'dev', title: 'dev', openedBy: { by: 'agent', sessionId: 'f-1' } }],
            slots: 0,
          }) as never,
        text: async () => screens(),
        foreground: async () => 'bash',
      },
      control,
      act: async (_id: string, _op: string, fn: () => Promise<unknown>) => ok(await fn()),
      read: async (fn: (scope: RedactionScope) => unknown) => await fn(scope),
      clock: { now: () => now },
      sleep: async (ms: number) => {
        now += ms;
      },
    } as unknown as TerminalToolPorts;
    return new TerminalToolService(ports);
  };

  it('terminal.read answers exactly what the synchronous scope answered', async () => {
    const text = planted(60_000);
    const sync = await toolsOver(slicedScope(SECRETS, { async: false }), () => text).call(agent, {
      tool: 'terminal.read',
      name: 'dev',
    });
    const scope = slicedScope(SECRETS);
    const sliced = await toolsOver(scope, () => text).call(agent, { tool: 'terminal.read', name: 'dev' });
    expect(sliced.output).toBe(sync.output);
    expect(String(sliced.output).includes(SECRET)).toBe(false);
    expect(scope.asyncCalls).toBe(1);
  });

  it('terminal.wait decides on the masked screen, masking an unchanged screen once while the vault is unchanged', async () => {
    const screen = planted(40_000);
    const scope = slicedScope(SECRETS, { fingerprint: () => 'v1' });
    const waited = await toolsOver(scope, () => screen).call(agent, {
      tool: 'terminal.wait',
      name: 'dev',
      text: 'never-on-screen',
      timeoutMs: 1_000,
    });
    expect(waited.matched).toBe(false);
    // Polls every AGENT_TOOL_POLL_MS for 1,000 ms: many looks, ONE masking of the unchanged screen, plus the final tail.
    expect(scope.asyncCalls).toBe(2);
  });

  it('terminal.wait masks again when the vault changed between polls (a value just added is never matched raw)', async () => {
    const screen = planted(40_000);
    let version = 0;
    const scope = slicedScope(SECRETS, { fingerprint: () => `v${String(version++)}` });
    await toolsOver(scope, () => screen).call(agent, {
      tool: 'terminal.wait',
      name: 'dev',
      text: 'never-on-screen',
      timeoutMs: 600,
    });
    expect(scope.asyncCalls).toBeGreaterThan(3);
  });

  it('terminal.wait without a fingerprint masks every poll', async () => {
    const screen = planted(10_000);
    const scope = slicedScope(SECRETS);
    await toolsOver(scope, () => screen).call(agent, {
      tool: 'terminal.wait',
      name: 'dev',
      text: 'never-on-screen',
      timeoutMs: 600,
    });
    expect(scope.asyncCalls).toBeGreaterThan(3);
  });

  it('a wait for text hidden by the mask never matches the raw value', async () => {
    const screen = `$ echo ${SECRET}\n`;
    const waited = await toolsOver(slicedScope(SECRETS), () => screen).call(agent, {
      tool: 'terminal.wait',
      name: 'dev',
      text: SECRET,
      timeoutMs: 400,
    });
    expect(waited.matched).toBe(false);
  });

  it(`worst case (M): 2,000 lines x 400 columns (800 KB) read and waited never hold the thread over ${BOUND_MS} ms`, async () => {
    const rows = Array.from({ length: 2_000 }, (_, row) =>
      (row % 50 === 0 ? `k ${SECRET} ` : `row ${row} `).padEnd(400, '-'),
    ).join('\n');
    await toolsOver(slicedScope(SECRETS), () => rows.slice(0, 20_000)).call(agent, {
      tool: 'terminal.read',
      name: 'dev',
    }); // warm
    const { gaps, total, ticks } = await gapsOfRepeated(async () => {
      await toolsOver(slicedScope(SECRETS, COSTLY), () => rows).call(agent, {
        tool: 'terminal.read',
        name: 'dev',
        lines: 2_000,
      });
      await toolsOver(slicedScope(SECRETS, COSTLY), () => rows).call(agent, {
        tool: 'terminal.wait',
        name: 'dev',
        text: 'zzz',
        timeoutMs: 500,
      });
    });
    console.log(
      `terminal.read/wait 800 KB: ${describeGaps(gaps, BOUND_MS)}, total ${total.toFixed(0)} ms, ${ticks} ticks`,
    );
    expect(holdProblems(gaps, BOUND_MS)).toEqual([]);
  }, 60_000);
});
