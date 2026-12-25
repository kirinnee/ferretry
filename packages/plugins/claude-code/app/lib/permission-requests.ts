/**
 * A CLAUDE CODE PERMISSION PROMPT, in the browser: the one call that answers it, and the plain words every
 * surface uses for it.
 *
 * The daemon reads the prompt off the ferret's own pane and answers it only while the pane still shows that very
 * request. Everything a person is shown about it is built from the helpers below, so the surfaces cannot describe
 * one request several ways.
 */

import { SEVERAL_LINES, TEXT_IN_BOX, commandNotWhole } from '@ferretry/core-ferrets/contract';
import {
  type PermissionAnswerRequest,
  PermissionAnswerRequestSchema,
  type PermissionAnswerResult,
  PermissionAnswerResultSchema,
  type PermissionOption,
  type PermissionRequest,
} from '../../contract/index.ts';
import { AnswerRefusal, type ClaudeCodeClient, refusedWith } from './client.ts';

/** The refusal code for a prompt the pane no longer shows. */
export const PERMISSION_PROMPT_GONE = 'permission_prompt_gone';

/**
 * The prompt this answer was for is no longer on the ferret's screen: answered at the machine, timed out, or
 * replaced by another. Nothing was typed; the page must re-read the ferret.
 */
export class PermissionPromptGone extends AnswerRefusal {
  constructor(message: string) {
    super(409, message, PERMISSION_PROMPT_GONE);
    this.name = 'PermissionPromptGone';
  }
}

/**
 * Answers the permission prompt on the ferret's pane. Governed as the Console is (`terminal.use`), so a refusal
 * comes back as the same grant error a Console write raises. `cleared: false` means the keys landed and the same
 * prompt is still up: the caller says so and never sends them again by itself.
 */
export const answerPermissionRequest = async (
  client: ClaudeCodeClient,
  ferret: string,
  answer: PermissionAnswerRequest,
): Promise<PermissionAnswerResult> => {
  let raw: unknown;
  try {
    raw = await client.call('POST /v1/ferrets/:ferretId/permission', {
      params: { ferretId: ferret },
      body: PermissionAnswerRequestSchema.parse(answer),
    });
  } catch (error) {
    if (refusedWith(error, 409, PERMISSION_PROMPT_GONE)) throw new PermissionPromptGone(error.message);
    throw error;
  }
  const result = PermissionAnswerResultSchema.parse(raw);
  if (result.requestId !== answer.requestId) throw new AnswerRefusal(502, 'daemon answered another prompt');
  return result;
};

/* ---------- plain words ---------------------------------------------------- */

/** How long a `what` may be in a notification or a status line before it is shortened. */
const PERMISSION_WHAT_SHORT = 48;

const isPathAction = (request: PermissionRequest): boolean =>
  request.action === 'read' || request.action === 'edit' || request.action === 'create';

const truncate = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/**
 * A path a glance can read: the head it starts from and the file it names, the middle elided —
 * `~/…/turn-008.md`. A path short enough to show whole is shown whole.
 */
export const shortPath = (path: string, max = PERMISSION_WHAT_SHORT): string => {
  if (path.length <= max) return path;
  const segments = path.split('/');
  const base = segments.at(-1) ?? '';
  const head = segments[0] === '' ? `/${segments[1] ?? ''}` : (segments[0] ?? '');
  if (segments.length < 4 || base === '') return truncate(path, max);
  return truncate(`${head}/…/${base}`, max);
};

/** The command, path or URL, short enough for a notification: one line, the middle of a path elided. */
export const shortPermissionWhat = (request: PermissionRequest, max = PERMISSION_WHAT_SHORT): string | undefined => {
  if (request.what === undefined) return undefined;
  const line = request.what.replace(/\s+/gu, ' ').trim();
  return isPathAction(request) ? shortPath(line, max) : truncate(line, max);
};

/**
 * What every surface says when a command was asked for and could not be read for sure: true words, never the harness's tip
 * or a half of a command passed off as the command.
 */
export const COMMAND_UNREADABLE = 'the command could not be read, look at the terminal';

/** The one sentence a card that can only be denied says. */
export const DENY_ONLY_SENTENCE =
  'The command could not be read whole, so it can only be denied here. To allow it, look at the terminal.';

/** The same for a question nobody has a reading for: it may be about something else than a command. */
export const DENY_ONLY_QUESTION =
  'This question could not be read whole, so it can only be denied here. To allow it, look at the terminal.';

/**
 * Whether the request has no row that allows anything. A request the RUNNER could not show whole is made so (an ACP ferret has no
 * terminal): its `question` is then the runner's own sentence saying why, and the card sends nobody to a terminal.
 */
export const hasNoAllowRow = (request: PermissionRequest): boolean =>
  request.options.every(option => option.kind === 'deny');

/** Whether what the prompt asks is not known WHOLE: the daemon's one test, shared with the answer path. */
export const commandUnreadable = (request: PermissionRequest): boolean => commandNotWhole(request);

/** What the action is, when the prompt names no command, path or URL. */
const NOUN: Readonly<Record<'run' | 'read' | 'edit' | 'create' | 'fetch', string>> = {
  run: 'a command',
  read: 'a file',
  edit: 'a file',
  create: 'a file',
  fetch: 'a web page',
};

/**
 * The request as a verb phrase with no subject — `read /etc/hostname`, ``run `curl -s …` ``, `exit plan
 * mode and start`. `what` is the form to show: the whole one, or {@link shortPermissionWhat}'s.
 */
export const permissionPhrase = (request: PermissionRequest, what = request.what): string => {
  switch (request.action) {
    case 'run':
      return what === undefined ? `run ${NOUN.run} (${COMMAND_UNREADABLE})` : `run \`${what}\``;
    case 'read':
    case 'edit':
    case 'create':
    case 'fetch':
      return `${request.action} ${what ?? NOUN[request.action]}`;
    case 'use':
      return `use ${what ?? request.tool}`;
    case 'exit-plan':
      return 'exit plan mode and start';
    case 'other':
      return `use ${request.tool}`;
  }
};

/**
 * The sentence's subject and verb, so a surface can draw the command or path after it in its own face:
 * `Hadi wants to read` + `/etc/hostname`. `what` is absent when the phrase already says everything.
 */
export interface PermissionWords {
  readonly lead: string;
  readonly what?: string;
  /** The raw lines of the dialog, when the command could not be read: shown as they are, never as the command. */
  readonly raw?: string;
  /** What the AGENT wrote about the command: shown apart and named, after the command, never as the command. */
  readonly says?: string;
  /** What a path request carries besides its path, shown apart: the short fields of an edit, and the length of the text that is not shown. */
  readonly note?: string;
  /** What the harness itself says about the question (a rule that overrides auto mode): shown apart, never as the command. */
  readonly reason?: string;
}

/** One part of a tool call's note, as the card draws it. */
export type NoteBlock =
  | { readonly kind: 'server'; readonly rows: string }
  | { readonly kind: 'claude'; readonly text: string }
  | { readonly kind: 'plain'; readonly text: string };

const SERVER_LEAD = 'The server says:\n';
const CLAUDE_LEAD = 'Claude Code says: ';

/**
 * A tool call's note in the parts the pane reader wrote it in: the server's own words (every row behind a mark, the label on its
 * own line), then Claude's own lines. The card draws the server's words in a block of their own and Claude's lines OUTSIDE it, so
 * a row a server wrote to look like Claude's can never stand where Claude's own line does. A note with neither lead is ONE plain
 * part, whole.
 */
export const noteBlocks = (note: string): readonly NoteBlock[] => {
  const parts = note.split('\n\n');
  if (!parts.some(part => part.startsWith(SERVER_LEAD) || part.startsWith(CLAUDE_LEAD)))
    return [{ kind: 'plain', text: note }];
  return parts.map(
    (part): NoteBlock =>
      part.startsWith(SERVER_LEAD)
        ? { kind: 'server', rows: part.slice(SERVER_LEAD.length) }
        : part.startsWith(CLAUDE_LEAD)
          ? { kind: 'claude', text: part.slice(CLAUDE_LEAD.length) }
          : { kind: 'plain', text: part },
  );
};

/**
 * What a run's `detail` holds besides its command: what the agent wrote, then an empty line, then what the harness says
 * (`bashDetail` in the pane reader writes it so). Nothing else is drawn from it, and never as the command.
 */
const notesOf = (request: PermissionRequest): { readonly says?: string; readonly reason?: string } => {
  if (request.action !== 'run' || request.detail === undefined) return {};
  const [says = '', ...rest] = request.detail.split('\n\n');
  const reason = rest.join('\n\n');
  return { ...(says === '' ? {} : { says }), ...(reason === '' ? {} : { reason }) };
};

/**
 * A value of several rows: the pane reader says the true reason as the first row of the detail, and the rows of the call after it.
 * The card draws that sentence as its own paragraph, OUTSIDE the box of rows (it is not a part of the request), and then needs no
 * second reason beside it.
 */
export const severalLinesReason = (request: PermissionRequest): boolean =>
  request.detail === SEVERAL_LINES || request.detail?.startsWith(`${SEVERAL_LINES}\n`) === true;

/** The request as a sentence about `agent`, split where the command or path begins. */
export const permissionWords = (agent: string, request: PermissionRequest): PermissionWords => {
  if (request.action === 'other') {
    const raw = [request.what, request.detail].filter(text => text !== undefined).join('\n');
    return { lead: `${agent} needs permission to use ${request.tool}`, ...(raw === '' ? {} : { raw }) };
  }
  // A program without a terminal (ACP, harness key `acp:…`) says its own reason on a question that asks nothing it can show: what it
  // sent besides stays a note, as before. Claude's pane rows stand as they are, in a raw block.
  if (commandUnreadable(request) && severalLinesReason(request)) {
    const rows = (request.detail as string).slice(SEVERAL_LINES.length).replace(/^\n/u, '');
    return {
      lead: `${agent} wants to ${permissionPhrase(request)}`,
      reason: SEVERAL_LINES,
      ...(rows === '' ? {} : { raw: rows }),
    };
  }
  if (commandUnreadable(request) && (request.action === 'run' || !request.harness.startsWith('acp:')))
    return {
      lead: `${agent} wants to ${permissionPhrase(request)}`,
      ...(request.detail === undefined ? {} : { raw: request.detail }),
    };
  // What a request carries besides its input is drawn whether or not the input was found: a card never drops it.
  // (A run's detail is the pane's: what the agent said, then what the harness said, apart from the command. Never read by its words.)
  const note =
    request.detail !== undefined && request.action !== 'exit-plan' && request.action !== 'run'
      ? { note: request.detail }
      : {};
  if (request.action === 'exit-plan' || request.what === undefined)
    return { lead: `${agent} wants to ${permissionPhrase(request)}`, ...note };
  return { lead: `${agent} wants to ${request.action}`, what: request.what, ...notesOf(request), ...note };
};

/**
 * What "don't ask again" means for a tool call: Claude remembers the TOOL, not the arguments it was shown, so every later call of it
 * goes through with whatever it is given. The button says so (a card that shows the arguments of ONE call must not let a person
 * think they are the ones allowed from now on).
 */
const ALWAYS_THIS_TOOL = 'Always allow this tool, whatever it is given';

/** One answer button: what it does in the app's words, and what the harness said, which is never hidden. */
export interface PermissionOptionWords {
  readonly label: 'Allow once' | 'Always allow' | typeof ALWAYS_THIS_TOOL | 'Allow and switch to auto mode' | 'Deny';
  /** The harness's own words for an always-allow, because they say WHAT will be allowed from now on. */
  readonly secondary?: string;
  /** The harness's exact label, for `title` and the accessible name. */
  readonly harness: string;
}

const OPTION_LABEL: Readonly<Record<PermissionOption['kind'], PermissionOptionWords['label']>> = {
  allow: 'Allow once',
  'allow-always': 'Always allow',
  deny: 'Deny',
};

/** Whether the harness's own words for a row are its "switch to auto mode" (the label may be broken over lines in a narrow pane). */
const switchesToAutoMode = (option: PermissionOption): boolean =>
  option.kind === 'allow-always' && /switch\s*to\s*auto\s*mode/iu.test(option.label);

export const permissionOptionWords = (option: PermissionOption): PermissionOptionWords => ({
  label: switchesToAutoMode(option) ? 'Allow and switch to auto mode' : OPTION_LABEL[option.kind],
  ...(option.kind === 'allow-always' ? { secondary: option.label } : {}),
  harness: option.label,
});

/** The words of one button of THIS request: for a tool call, "don't ask again" is said to cover the tool, whatever it is given. */
export const requestOptionWords = (request: PermissionRequest, option: PermissionOption): PermissionOptionWords => {
  const words = permissionOptionWords(option);
  // Only Claude Code's own "don't ask again" remembers the tool: another program's row says its own words.
  return request.harness === 'claude-code' && request.action === 'use' && words.label === 'Always allow'
    ? { ...words, label: ALWAYS_THIS_TOOL }
    : words;
};

/** The sentence a blocked question carries instead of buttons, or none for an ordinary one. */
export const blockedWords = (request: PermissionRequest): string | undefined =>
  request.blockedBy === undefined ? undefined : TEXT_IN_BOX;

/**
 * The rows a card offers. A command not known WHOLE can only be denied: no Allow once, no Always, no switch to auto mode (the
 * daemon refuses every one of them too, see the pane reader).
 */
export const offeredOptions = (request: PermissionRequest): readonly PermissionOption[] => {
  // The box holds unsent text: no button at all, not even Deny (its Escape would go into the box).
  if (request.blockedBy !== undefined) return [];
  if (!commandUnreadable(request) && !hasNoAllowRow(request)) return request.options;
  const refusals = request.options.filter(option => option.kind === 'deny');
  // A request the runner made deny-only carries two refusals (the wire wants two rows: the agent's own reject and a cancel): one button says it.
  return hasNoAllowRow(request) ? refusals.slice(0, 1) : refusals;
};
