/**
 * `fy watch start|stop|show|heard|approve` (E12). A watch is built from flags, then sent whole: the daemon parses it (a typo is a 400)
 * and decides who may do what. Each write mints one request id, so a retry is the same request.
 */
import {
  endpointsClient,
  type PluginClient,
  type TerminalIo,
  type VerbHandler,
  type VerbInvocation,
} from '@ferretry/kernel/manifest';
import { readTask, readTopicTree } from '@ferretry/plugin-board/contract';
import { MAX_WATCH_MESSAGES, type WatchRow, WatchEndpoints } from '../../contract/index.ts';
import { SHOWN_COMMANDS } from '../../contract/shown-commands.ts';

const OK = 0;
const USAGE = 2;
const DEFAULT_TIMEOUT_SEC = 30;

type WatchVerb = 'watch start' | 'watch stop' | 'watch show' | 'watch heard' | 'watch approve';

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

/** An instant in Pacific time, as the card shows it. */
const pacificAt = (instant: string): string =>
  `${new Date(instant).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' })} Pacific`;

/**
 * What the status line says to whoever reads it, a lead included: only the OWNER approves, on his agenda item or by typing the command
 * himself (the daemon refuses a ferret). A watch whose folder cannot be read cannot be approved now, so it names no command.
 */
const statusOf = (row: WatchRow): string => {
  // A watch that is over waits for nobody: it says what it is.
  if (row.state !== 'active') return `${row.state}: nothing runs`;
  if (row.approval === 'approved')
    return row.folder === undefined
      ? 'approved, but the folder cannot be read now: nothing runs until it can'
      : 'approved';
  return row.folder === undefined
    ? "WAITING FOR THE OWNER: it cannot be approved now, the lead's folder cannot be read; nothing runs"
    : `WAITING FOR THE OWNER: only the owner approves this, on its agenda item or by typing ${SHOWN_COMMANDS.watchApprove(row.task, row.digest)} themselves; nothing runs until then`;
};

const spent = (row: WatchRow): boolean => (row.messagesToday ?? 0) >= MAX_WATCH_MESSAGES;
const messagesWords = (row: WatchRow): string =>
  `${String(row.messagesToday ?? 0)} of ${String(MAX_WATCH_MESSAGES)} today${spent(row) ? ': what the checks find next waits in the Log' : ''}`;

/** The lead of the topic a task is on, or the sentence that says why there is none to wake. */
const topicLead = async (
  client: PluginClient,
  taskId: string,
): Promise<{ readonly lead: string } | { readonly why: string }> => {
  const name = 'name the ferret to wake: --wake <ferret>';
  const { card: task } = readTask(await client.call('GET /v1/board/tasks/:taskId', { params: { taskId } }));
  // A task that is not triaged yet holds the topic it was made for beside its Work block.
  const topic = task.effectiveTopic ?? task.topic;
  if (topic == null) return { why: `${taskId} is on no topic, so it has no lead: ${name}` };
  const { lead } = readTopicTree(await client.call('GET /v1/board/topics/:ask', { params: { ask: topic.id } })).topic;
  return lead === undefined ? { why: `the topic of ${taskId} has no lead: ${name}` } : { lead };
};

/** Not over, and yet nothing looks: it waits for the owner's yes, or its folder cannot be read. */
const waits = (row: WatchRow): boolean =>
  row.state === 'active' && (row.approval !== 'approved' || row.folder === undefined);

/**
 * THE LAST LINE, because a ferret reads the end of an answer: whether this watch looks at anything now. One that waits is never called running (a ferret
 * once told its owner "I am watching" of a watch that waited).
 */
const lastLine = (row: WatchRow): string => {
  if (row.state !== 'active') return `NOT WATCHING: it is over (${row.state})`;
  if (row.approval !== 'approved') return "NOT WATCHING YET: it waits for the owner's yes";
  if (row.folder === undefined) return "NOT WATCHING NOW: the lead's folder cannot be read";
  return row.spec.window === 'forever'
    ? 'WATCHING until it is stopped'
    : `WATCHING until ${pacificAt(row.spec.window.until)}`;
};

function renderWatch(row: WatchRow): string {
  const s = row.stats;
  const lines = [
    `${row.task}  ${row.state}  ${statusOf(row)}`,
    `probe: ${row.spec.probe.kind}  ${printable(row.spec.probe.target)}  (every ${String(row.spec.everySec)} s, timeout ${String(row.spec.probe.timeoutSec)} s)`,
    `started: ${pacificAt(s.startedAt)}   runs as ${printable(row.lead)} in ${row.folder === undefined ? 'a folder that cannot be read now' : printable(row.folder)}`,
    `folder: ${row.folder === undefined ? 'cannot be read' : printable(row.folder)}`,
    `wakes: ${printable(row.spec.wake)} (${printable(row.lead)})   window: ${row.spec.window === 'forever' ? 'until stopped' : `until ${row.spec.window.until}`}   now: ${waits(row) ? 'not watching' : row.window.state}${row.window.canProve ? ' (can prove)' : ''}`,
    `rules: ${row.spec.rules.length === 0 ? 'none' : row.spec.rules.map(rule => printable(JSON.stringify(rule))).join(' ')}${row.spec.decisionApi ? '  +decision API' : ''}${row.spec.modelFilter ? '  +model' : ''}`,
    `checks: ${String(s.checks)}  wakes: ${String(s.wakes)}  quiet in a row: ${String(s.quietRun)}  probe failures in a row: ${String(s.failuresInARow)}${row.brokenReported ? '  (broken, reported)' : ''}`,
    ...(row.messagesToday === undefined ? [] : [`messages: ${messagesWords(row)}`]),
    `digest: ${row.digest}`,
    ...(row.note === undefined ? [] : [`note: ${printable(row.note)}`]),
  ];
  for (const check of row.recent.slice(0, 5))
    lines.push(`  ${check.tickAt}  ${check.outcome}  ${printable(check.reason)}`);
  lines.push(lastLine(row));
  return `${lines.join('\n')}\n`;
}

export function buildWatchVerbs(client: PluginClient, io: TerminalIo): Record<WatchVerb, VerbHandler> {
  const usage = (message: string): number => {
    io.err(`${message}\n`);
    return USAGE;
  };
  const headers = () => ({ 'x-fy-request-id': crypto.randomUUID() });
  const api = endpointsClient(WatchEndpoints, client);
  const print = (invocation: VerbInvocation, row: WatchRow): number => {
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
      let wake = textOf(invocation, 'wake');
      if (wake === undefined) {
        const found = await topicLead(client, id);
        if ('why' in found) return usage(found.why);
        wake = found.lead;
      }
      const spec = {
        probe: { kind: textOf(invocation, 'probe'), target: textOf(invocation, 'target'), timeoutSec: timeout },
        everySec: every,
        window: until === undefined ? 'forever' : { until },
        rules,
        wake,
        decisionApi: has(invocation, 'api'),
        modelFilter: has(invocation, 'model'),
      };
      const row = await api.startWatch({ params: { task: id }, body: { spec } as never, headers: headers() });
      // The end it did not name is the machine's word: said, so nobody is surprised when it stops.
      if (until === undefined && row.spec.window !== 'forever' && !has(invocation, 'json'))
        io.out(`No --until was given, so it ends by itself on ${pacificAt(row.spec.window.until)}.\n`);
      return print(invocation, row);
    },
    'watch stop': async invocation => {
      const id = task(invocation);
      if (id === undefined) return usage('name the task (for example F12)');
      return print(invocation, await api.stopWatch({ params: { task: id }, body: {}, headers: headers() }));
    },
    'watch show': async invocation => {
      const id = task(invocation);
      if (id === undefined) return usage('name the task (for example F12)');
      return print(invocation, await api.watch({ params: { task: id } }));
    },
    'watch heard': async invocation => {
      const id = task(invocation);
      if (id === undefined) return usage('name the task (for example F12)');
      const row = await api.heardWatch({ params: { task: id }, headers: headers() });
      io.out(
        has(invocation, 'json')
          ? `${JSON.stringify(row)}\n`
          : spent(row)
            ? `${row.task}'s watch starts fresh, but it sent ${messagesWords(row)}.\n`
            : `${row.task}'s watch starts fresh: you hear at once if a check finds something again.\n`,
      );
      return OK;
    },
    'watch approve': async invocation => {
      const id = task(invocation);
      const digest = textOf(invocation, 'digest');
      if (id === undefined || digest === undefined)
        return usage(`name the task and the --digest \`${SHOWN_COMMANDS.watchShow('<task>')}\` printed`);
      return print(invocation, await api.approveWatch({ params: { task: id }, body: { digest }, headers: headers() }));
    },
  };
}
