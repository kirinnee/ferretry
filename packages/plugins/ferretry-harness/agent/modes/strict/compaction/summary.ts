// Ported from anomalyco/opencode@36ba068fa066832bbbd360480558bbfedcbaf25f:packages/core/src/session/compaction.ts:178-262 — MIT, Copyright (c) 2025 opencode. Changes: the `compaction_jobs` flag branch is dropped (Ferretry has no subagent/background-job checkpoint lists); texts are otherwise verbatim.

export const SUMMARY_TEMPLATE = `You MUST use this format for your response (you may omit sections that aren't applicable). Do not include the <template> tags in your response.
<template>
## Objective
- [one or two brief sentences describing what the user is trying to accomplish]

## Requirements
- [constraints, preferences, requirements, and scope boundaries stated by the user, or "(none)"]

## Decisions
- [decisions already made and why, or "(none)"]

## Work State
Break the objective into smaller goals and report which are completed, which are being worked on, and which are blocked.
### Completed
- [goals that have been completed; otherwise "(none)"]

### Active
- [goals currently being worked on; otherwise "(none)"]

### Blocked
- [anything blocking progress, and why; otherwise "(none)"]

## Next Move
1. [ordered list of next actions, or "(none)"]

## Relevant Files
List the files and directories, other than the current working directory, that another agent would need to open to continue this work. Include at most 15, most important first. Do not list every file that was read or changed. Include paths outside the current working directory when relevant. If none, write "(none)".
- \`[file or directory path]\`: [brief reason it matters]

## Important Context
- [facts the next agent cannot continue without and cannot easily find on its own; or "(none)"]
</template>`;

export const SUMMARY_RULES = `Rules:
- Keep each section concise. Use terse, single-line bullets, not prose paragraphs or nested lists.
- Prefer short references over detailed restatement. It is fine to leave out information the next agent can recover from the code or the files listed above.
- Preserve exact file paths, symbols, commands, error strings, URLs, and identifiers.
- Carry forward only user questions or requests that remain unanswered or require further action. Do not repeat ones that newer history has answered or resolved. Preserve exact wording when carrying one forward.
- Preserve consequential workflow state, including whether changes are uncommitted, committed, pushed, under review, or merged.
- Do not mention the summary process or that context was compacted.`;

/** Summaries written with the previous template carry this catch-all heading. */
export const EARLIER_FORMAT_HEADING = '## Additional Context';

/** Sent once more when the first reply skipped the template. */
export const NUDGE =
  'The previous response did not fill in the required summary template. Do not call tools. Return the summary as text using the exact section headings from the template.';

/** The prompt that follows the conversation: a first summary (`update` false) or a consolidation of a checkpoint. */
export const buildPrompt = (update: boolean, earlierFormat = false): string => {
  const shared = [
    `Summarize only what the user and the assistant said and did. Leave out instructions and setup the assistant was given rather than told by the user: repository conventions, instruction files such as AGENTS.md, and environment details like the session ID. The next agent receives current versions of all of these separately.`,
    SUMMARY_TEMPLATE,
    SUMMARY_RULES,
    'Do not continue the task or call tools.',
    'Return only the structured summary in the requested format. Do not include a preamble, explanation, or other commentary.',
  ];
  if (!update) {
    return [
      'You MUST summarize the conversation above into a structured summary that will be given to another agent to resume the work.',
      ...shared,
    ].join('\n\n');
  }
  return [
    'Update the existing checkpoint in the conversation above into one consolidated summary.',
    ...(earlierFormat
      ? [
          'The existing checkpoint was written with an earlier format that recorded far more detail than this one asks for. Rewrite it at the level of detail described below rather than carrying its detail forward. Keep its requirements, decisions, and open questions; they came from earlier conversation with the user.',
        ]
      : []),
    'Newer history always takes precedence over the existing checkpoint. Preserve previous information unless newer history clearly contradicts, supersedes, resolves, or makes it stale. If something is no longer relevant to continuing the work, you may remove it.',
    'Incorporate newer requirements, decisions, progress, and context. Reconcile Work State and Next Move: move completed work out of Active, remove resolved blockers and answered questions, and preserve unresolved or pending work.',
    'Return only the updated Markdown sections. Do not reproduce the `<conversation-checkpoint>`, `<summary>`, or `<recent-context>` wrapper tags from the previous checkpoint.',
    ...shared,
  ].join('\n\n');
};

/** The heading lines a filled-in summary must contain at least one of. */
const SUMMARY_HEADINGS: readonly string[] = SUMMARY_TEMPLATE.split('\n').filter(line => line.startsWith('##'));

/** Whether a reply used the template: any line, trimmed, equal to one of its headings. */
export const isFilled = (text: string): boolean =>
  text.split('\n').some(line => SUMMARY_HEADINGS.includes(line.trim()));

const CHECKPOINT_CLOSE = '</conversation-checkpoint>';
/** The line that introduces the pinned request, after the historical frame. */
const PINNED_LEAD = "The user's current request, still in progress. Continue it:";
const PINNED_OPEN = '<current-request>\n';
/** What stands between the frame's end and the pinned request's text. */
const PINNED_MARKER = `${CHECKPOINT_CLOSE}\n\n${PINNED_LEAD}\n${PINNED_OPEN}`;
/** The close tag states the request's length, so it can be cut out again whatever text it holds. */
const pinnedClose = (length: number): string => `\n</current-request length="${length}">`;
const PINNED_CLOSE_AT_END = /\n<\/current-request length="(\d+)">$/u;

/**
 * The frame (up to and including its close tag) and the pinned request of a rendered checkpoint (the inverse of `renderCheckpoint`'s last part), or
 * undefined when the text carries none. The request is cut out from the END by the length its close tag states, and
 * is accepted only when the marker stands right before it, so no text inside the request or the frame can fake a
 * boundary.
 */
export const splitPinned = (text: string): { readonly frame: string; readonly pinned: string } | undefined => {
  const close = PINNED_CLOSE_AT_END.exec(text);
  if (close === null) return undefined;
  const length = Number(close[1]);
  const end = close.index;
  const start = end - length;
  if (start < PINNED_MARKER.length || !text.slice(0, start).endsWith(PINNED_MARKER)) return undefined;
  return {
    frame: text.slice(0, start - PINNED_MARKER.length + CHECKPOINT_CLOSE.length),
    pinned: text.slice(start, end),
  };
};

/**
 * The one user message that stands in for everything a compaction replaced (upstream `to-llm-message.ts:349`). The
 * pinned request, when there is one, follows the frame: the frame says its content is history, and the live request
 * must not read as history.
 */
export const renderCheckpoint = (summary: string, recent: string, pinned?: string): string =>
  [
    '<conversation-checkpoint>',
    'The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.',
    '',
    `<summary>\n${summary}\n</summary>`,
    ...(recent ? ['', `<recent-context>\n${recent}\n</recent-context>`] : []),
    CHECKPOINT_CLOSE,
    ...(pinned === undefined ? [] : ['', PINNED_LEAD, `${PINNED_OPEN}${pinned}${pinnedClose(pinned.length)}`]),
  ].join('\n');
