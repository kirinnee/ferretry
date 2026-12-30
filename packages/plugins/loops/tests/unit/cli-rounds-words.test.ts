import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildRoundVerbs } from '../../../rounds/cli/lib/round-commands.ts';
import type { FindingsAnswer } from '../../contract/index.ts';

const HEAD = 'a'.repeat(40);

interface Sent {
  readonly route: string;
  readonly init: { params?: Record<string, string>; query?: Record<string, string>; body?: unknown };
}

describe('fy round finding and rule: words from standard input', () => {
  const AWKWARD = 'it\'s "quoted" `tick` $HOME\nsecond line, ünïcode';
  const answer: FindingsAnswer = { task: 'F12', round: 1, findings: [{ id: 'fnd-1', issue: 'iss-1' }] };
  const world = (input: string, tty = false) => {
    const sent: Sent[] = [];
    const err: string[] = [];
    const reads: string[] = [];
    const client = {
      call: async (route: string, init: Sent['init'] = {}) => {
        sent.push({ route, init });
        return answer;
      },
    } as unknown as PluginClient;
    const io = {
      out: () => undefined,
      err: (text: string) => err.push(text),
      isTty: tty,
      stdinIsTty: tty,
    } as TerminalIo;
    const verbs = buildRoundVerbs(client, io, async path => {
      reads.push(path);
      return input;
    });
    return { sent, err, reads, verbs };
  };
  /** What the first call sent, as the body of the request. */
  const bodyOf = (w: { sent: Sent[] }) =>
    (w.sent[0]?.init.body ?? {}) as { reason: string; findings: { text: string; reachPath: string }[] };
  const finding = (options: VerbInvocation['options']) =>
    ({
      args: ['F12'],
      options: {
        ...{ sha: HEAD, lens: 'rules', severity: 'high', at: 'src/a.ts:40', 'outside-diff': true },
        ...{ evidence: ['test:a.test.ts: no row'] },
        ...options,
      },
    }) as VerbInvocation;

  test('--text and --reach arrive letter for letter, each from its own "-"', async () => {
    const w = world(`${AWKWARD}\n`);
    expect(await w.verbs['round finding'](finding({ text: '-', reach: 'typed' }))).toBe(0);
    expect(bodyOf(w).findings[0]).toMatchObject({
      text: AWKWARD,
      reachPath: 'typed',
    });
    expect(w.reads).toEqual(['-']);
  });

  test('--reason of a ruling arrives letter for letter', async () => {
    const w = world(`${AWKWARD}\n`);
    await w.verbs['round rule']({ args: ['F12', 'iss-4'], options: { reason: '-' } } as VerbInvocation).catch(() => 0);
    expect(bodyOf(w).reason).toBe(AWKWARD);
  });

  test('two "-", an empty input and a terminal are usage errors that send nothing and never wait', async () => {
    const two = world('words');
    expect(await two.verbs['round finding'](finding({ text: '-', reach: '-' }))).toBe(2);
    expect(two.err.join('')).toContain('--text and --reach both ask for standard input');
    const empty = world('\n');
    expect(await empty.verbs['round finding'](finding({ text: '-' }))).toBe(2);
    expect(empty.err.join('')).toContain('standard input is empty');
    const terminal = world('would hang', true);
    expect(await terminal.verbs['round finding'](finding({ text: '-' }))).toBe(2);
    expect(terminal.err.join('')).toContain("fy round finding F12 --text - <<'EOF'");
    for (const each of [two, empty, terminal]) expect(each.sent).toEqual([]);
    expect(terminal.reads).toEqual([]);
  });
});
