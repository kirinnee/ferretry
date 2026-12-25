import type { OpenWork, TranscriptEvent } from '../../../contract/index.ts';
import { endReport, leftRunning } from './time-facts.ts';

/**
 * WHETHER A FERRET AT REST HAS WORK OF ITS OWN STILL OPEN, read off the newest events of its transcript. Pure.
 *
 * A ferret whose turn is over can still be waiting on something it started (a build or test run left in the background, a
 * helper agent, a monitor, a timer): the harness wakes it when that ends. A computer restart kills the work, so a ferret
 * brought back without a word would sleep for ever. `'none'` is therefore said ONLY for what the transcript proves:
 *
 * - `whole`: the events are the ferret's WHOLE transcript, read from byte zero, with fewer raw records than the read's limit (a window
 *   that may be cut says `'open'`: a start outside it cannot be seen, and neither can its end report);
 * - the newest event is the ferret's OWN answer: an assistant message the model wrote, not the harness's (a limit line, an API
 *   error and the like are written by the harness: that turn was cut, not finished) and not a limit or error sentence;
 * - every tool call has its result, and the tool is one KNOWN to leave nothing running: a file or search tool, or Claude's shell
 *   tool whose result does not say the command was left running, or whose end was reported (`<task-notification>`) or killed;
 * - any other tool (a monitor, a helper agent, a timer, a wake-up, a cron entry, an MCP tool, a Codex script) is an unknown shape:
 *   `'open'`, because it may have started something.
 *
 * Anything else is `'open'`: the caller keeps today's behaviour for it.
 */

/** Tools that read or write files, search, or ask the web: none of them leaves anything running. */
const LEAVES_NOTHING = new Set([
  'read',
  'edit',
  'multiedit',
  'write',
  'notebookedit',
  'glob',
  'grep',
  'ls',
  'webfetch',
  'websearch',
  'todowrite',
  'toolsearch',
  'exitplanmode',
  'enterplanmode',
]);
/** Claude's shell tool: the only one whose result says whether it left the command running. */
const SHELL = new Set(['bash']);
/** Claude's tools that end a background command. */
const KILLS = new Set(['killshell', 'killbash', 'taskstop']);

/** How far into a shell result the lines that say the command went to the background are looked for. */
const HEAD_CHARS = 600;

/** A sentence the harness itself writes when a turn dies on the plan's limit or an API failure; never an answer. */
const CUT_TURN =
  /^\s*(?:API Error\b|Claude (?:AI )?usage limit|You(?:'|’)ve hit your (?:usage )?limit|You(?:'|’)re out of extra usage|Credit balance is too low|Invalid API key|Request timed out|Prompt is too long|Overloaded)/iu;

const fieldOf = (input: unknown, key: string): unknown =>
  typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)[key]
    : undefined;

export function openWorkIn(events: readonly TranscriptEvent[], whole: boolean): OpenWork {
  if (!whole || events.length === 0) return 'open';
  const newest = events.at(-1);
  if (newest === undefined || newest.kind !== 'message') return 'open';
  if (newest.role !== 'assistant' || newest.inputSource === 'harness') return 'open';
  if (newest.text.trim() === '' || CUT_TURN.test(newest.text)) return 'open';

  const results = new Map<string, { readonly text: string; readonly at: number }>();
  events.forEach((event, at) => {
    if (event.kind === 'tool-result')
      results.set(event.result.callId, {
        text: event.result.text ?? (typeof event.result.content === 'string' ? event.result.content : ''),
        at,
      });
  });
  const ended = new Set<string>();
  for (const event of events) {
    if (event.kind === 'message' && event.role !== 'assistant') {
      const report = endReport(event.text);
      if (report !== undefined) ended.add(report.handle);
    }
    if (event.kind === 'tool-call' && KILLS.has(event.call.name.toLowerCase())) {
      const id =
        fieldOf(event.call.input, 'shell_id') ??
        fieldOf(event.call.input, 'task_id') ??
        fieldOf(event.call.input, 'bash_id');
      if (typeof id === 'string') ended.add(`task:${id}`);
    }
  }
  for (const event of events) {
    if (event.kind !== 'tool-call') continue;
    const name = event.call.name.toLowerCase();
    if (LEAVES_NOTHING.has(name) || KILLS.has(name)) continue;
    if (!SHELL.has(name)) return 'open';
    const result = results.get(event.call.id);
    if (result === undefined) return 'open';
    const head = result.text.slice(0, HEAD_CHARS);
    const left = leftRunning(result.text);
    // Claude moves a command to the background ITSELF too (a message arrived while it ran, or its own timeout passed): those
    // results carry the task id in a different sentence and the call asked for no background at all.
    const moved = /moved to the background \(ID: ([A-Za-z0-9_-]{1,64})\)/u.exec(head)?.[1];
    if (left !== undefined && left.kind !== 'background') return 'open';
    const handle = left?.handle ?? (moved === undefined ? undefined : `task:${moved}`);
    if (handle !== undefined) {
      if (!ended.has(handle)) return 'open';
    } else if (fieldOf(event.call.input, 'run_in_background') === true || /background/iu.test(head)) return 'open';
  }
  return 'none';
}
