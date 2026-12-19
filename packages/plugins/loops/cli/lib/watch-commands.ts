/**
 * `fy watch start|stop|show|approve` (E12). A watch is built from flags, then sent whole: the daemon parses it (a typo is a 400)
 * and decides who may do what. Each write mints one request id, so a retry is the same request.
 */
import type { PluginClient, TerminalIo, VerbHandler, VerbInvocation } from '@ferretry/kernel/manifest';
import { type WatchRow, WatchRowSchema } from '../../contract/index.ts';

const OK = 0;
const USAGE = 2;
const DEFAULT_TIMEOUT_SEC = 30;

type WatchVerb = 'watch start' | 'watch stop' | 'watch show' | 'watch approve';

const textOf = (invocation: VerbInvocation, name: string): string | undefined => {
  const value = invocation.options[name];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[value.length - 1] as string | undefined;
  return undefined;
};
const listOf = (invocation: VerbInvocation, name: string): readonly string[] => {
  const value = invocation.options[name];
  return typeof value === 'string' ? [value] : Array.isArray(value) ? [...(value as readonly string[])] : [];
};
const has = (invocation: VerbInvocation, name: string): boolean => invocation.options[name] === true;

/** One `--rule` word as a rule of Part D's spec, or the sentence that says what is wrong with it. */
export const parseRuleFlag = (word: string): { readonly rule: unknown } | { readonly error: string } => {
  if (word === 'exit-nonzero' || word === 'changed') return { rule: { kind: word } };
  const colon = word.indexOf(':');
  const name = colon < 0 ? word : word.slice(0, colon);
  const rest = colon < 0 ? '' : word.slice(colon + 1);
  if (name === 'above' || name === 'below') {
    const limit = Number(rest);
    return rest.trim() === '' || !Number.isFinite(limit)
      ? { error: `--rule ${name}:N needs a number` }
      : { rule: { kind: 'threshold', op: name, limit } };
  }
  const text = {
    contains: ['contains', false],
    icontains: ['contains', true],
    'not-contains': ['not-contains', false],
    'inot-contains': ['not-contains', true],
  } as const;
  const found = text[name as keyof typeof text];
  if (found !== undefined)
    return rest === ''
      ? { error: `--rule ${name}:TEXT needs the text` }
      : { rule: { kind: found[0], text: rest, ignoreCase: found[1] } };
  return {
    error: `--rule ${word} is not a rule: exit-nonzero, above:N, below:N, contains:TEXT, icontains:TEXT, not-contains:TEXT, inot-contains:TEXT or changed`,
  };
};

/** Anything the eye cannot read as itself is shown as an escape: a second guard behind the write check (a stored row is read too). */
export const printable = (text: string): string =>
  text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char =>
    char === '\t' ? char : `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`,
  );

function renderWatch(row: WatchRow): string {
  const s = row.stats;
  const lines = [
    `${row.task}  ${row.state}  ${row.approval === 'approved' ? 'approved' : 'WAITING FOR THE OWNER: nothing runs until `fy watch approve`'}`,
    `probe: ${row.spec.probe.kind}  ${printable(row.spec.probe.target)}  (every ${String(row.spec.everySec)} s, timeout ${String(row.spec.probe.timeoutSec)} s)`,
    `wakes: ${printable(row.spec.wake)} (${printable(row.lead)})   window: ${row.spec.window === 'forever' ? 'until stopped' : `until ${row.spec.window.until}`}   now: ${row.window.state}${row.window.canProve ? ' (can prove)' : ''}`,
    `rules: ${row.spec.rules.length === 0 ? 'none' : row.spec.rules.map(rule => printable(JSON.stringify(rule))).join(' ')}${row.spec.decisionApi ? '  +decision API' : ''}${row.spec.modelFilter ? '  +model' : ''}`,
    `checks: ${String(s.checks)}  wakes: ${String(s.wakes)}  quiet in a row: ${String(s.quietRun)}  probe failures in a row: ${String(s.failuresInARow)}${row.brokenReported ? '  (broken, reported)' : ''}`,
    `digest: ${row.digest}`,
  ];
  for (const check of row.recent.slice(0, 5))
    lines.push(`  ${check.tickAt}  ${check.outcome}  ${printable(check.reason)}`);
  return `${lines.join('\n')}\n`;
}

export function buildWatchVerbs(client: PluginClient, io: TerminalIo): Record<WatchVerb, VerbHandler> {
  const usage = (message: string): number => {
    io.err(`${message}\n`);
    return USAGE;
  };
  const headers = () => ({ 'x-fy-request-id': crypto.randomUUID() });
  const print = (invocation: VerbInvocation, raw: unknown): number => {
    const row = WatchRowSchema.parse(raw);
    io.out(has(invocation, 'json') ? `${JSON.stringify(row)}\n` : renderWatch(row));
    return OK;
  };
  const task = (invocation: VerbInvocation): string | undefined => {
    const id = invocation.args[0]?.replace(/^&/u, '');
    return id === undefined || id === '' ? undefined : id;
  };
  return {
    'watch start': async invocation => {
      const id = task(invocation);
      if (id === undefined) return usage('name the task (for example F12)');
      const every = Number(textOf(invocation, 'every'));
      const timeoutText = textOf(invocation, 'timeout');
      const timeout = timeoutText === undefined ? Math.min(DEFAULT_TIMEOUT_SEC, every) : Number(timeoutText);
      const rules: unknown[] = [];
      for (const word of listOf(invocation, 'rule')) {
        const parsed = parseRuleFlag(word);
        if ('error' in parsed) return usage(parsed.error);
        rules.push(parsed.rule);
      }
      const until = textOf(invocation, 'until');
      const spec = {
        probe: { kind: textOf(invocation, 'probe'), target: textOf(invocation, 'target'), timeoutSec: timeout },
        everySec: every,
        window: until === undefined ? 'forever' : { until },
        rules,
        wake: textOf(invocation, 'wake'),
        decisionApi: has(invocation, 'api'),
        modelFilter: has(invocation, 'model'),
      };
      return print(
        invocation,
        await client.call('POST /v1/watches/:task', { params: { task: id }, body: { spec }, headers: headers() }),
      );
    },
    'watch stop': async invocation => {
      const id = task(invocation);
      if (id === undefined) return usage('name the task (for example F12)');
      return print(
        invocation,
        await client.call('POST /v1/watches/:task/stop', { params: { task: id }, body: {}, headers: headers() }),
      );
    },
    'watch show': async invocation => {
      const id = task(invocation);
      if (id === undefined) return usage('name the task (for example F12)');
      return print(invocation, await client.call('GET /v1/watches/:task', { params: { task: id } }));
    },
    'watch approve': async invocation => {
      const id = task(invocation);
      const digest = textOf(invocation, 'digest');
      if (id === undefined || digest === undefined)
        return usage('name the task and the --digest `fy watch show` printed');
      return print(
        invocation,
        await client.call('POST /v1/watches/:task/approve', {
          params: { task: id },
          body: { digest },
          headers: headers(),
        }),
      );
    },
  };
}
