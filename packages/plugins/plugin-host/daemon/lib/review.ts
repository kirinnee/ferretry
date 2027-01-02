import { clipAtWord, type RaiseInput } from '@ferretry/core-asks/contract/v2';
import { PLUGIN_TRUST_SENTENCE } from '../../contract/index.ts';
import type { FileStat } from './diff.ts';
import { revealInvisible } from './source-checks.ts';

/** What the owner reads at the yes. Every field is the plugin's own text or a name; nothing here is a secret. */
export interface ReviewFacts {
  readonly id: string;
  readonly version: string | undefined;
  readonly author: string | undefined;
  /** The ferret that wrote the folder, when the daemon could tell; absent means the owner's own hands or an unknown writer. */
  readonly changedBy: string | undefined;
  readonly whatChanged: string | undefined;
  readonly hookPoints: readonly string[];
  readonly programs: readonly string[];
  readonly osLimits: boolean;
  /** The manifest declares that the daemon half may load or run code at run time that nobody reviewed. */
  readonly loadsCodeAtRunTime: boolean;
  /** The files that changed with their line counts: the overview above the diff. */
  readonly stat: readonly FileStat[];
  /** The full diff against the approved version; a first version shows every file in full. */
  readonly diff: string;
  /** The approved version this replaces; absent for a first version. */
  readonly replaces: string | undefined;
  /** What is worth a look (patterns, never a gate: the built files are the boundary). */
  readonly advice: readonly string[];
  /** Why the manifest was refused, when it was: the owner then sees the problem, not a diff of an unusable plugin. */
  readonly refusal: string | undefined;
}

/**
 * What the owner reads FIRST when a plugin declares it may load code at run time: red, and in plain words. The marker
 * (`🔴`) is what the reading surfaces colour; the sentence stands without it.
 */
export const RED_FLAG_SENTENCE = 'This plugin can load and run code at run time that you did not review.';
const RED_FLAG = `## 🔴 ${RED_FLAG_SENTENCE}\nIts manifest declares \`loadsCodeAtRunTime\`. What you read below is only the code it ships with: whatever it loads while it runs (another file, a downloaded program, code it builds as text) is not in this diff and is not checked by anything. Approve only if you trust whoever wrote it.`;

/** The second red flag: the manifest names programs, so the daemon half may start them with the owner's rights. */
export const RED_PROGRAMS_SENTENCE = 'This plugin can start programs on your machine with your rights.';
const RED_PROGRAMS = `## 🔴 ${RED_PROGRAMS_SENTENCE}\nIts manifest names \`programs\` (listed below). Nothing checks which program it actually starts or what that program does. Approve only if you trust whoever wrote it.`;

/**
 * What the boundary sentence means in practice. A red flag shows what the manifest DECLARED; the built-file check looks for known
 * spellings only, so no red flag means no run-time loading was DETECTED, not that none can happen (reflection, another program,
 * WebAssembly and native libraries all reach code the check does not see).
 */
const APPROVING_DETAIL =
  'The daemon half runs as its own process with your rights: it can read any file you can, the secret store files included. The client half sees everything the app view shows. A red flag above means the plugin said it does more; no red flag means no run-time loading was DETECTED, not that none can happen: it could still reach code through reflection, start another program, or use WebAssembly or a native library in a way the check does not recognise.';

/** The context an ask may hold is 64 000 characters; the diff gets what the rest leaves. */
const CONTEXT_LIMIT = 60_000;

/** A fence longer than any run of backticks inside, so the text cannot close it early. */
function fenced(text: string, language: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/gu)].map(match => match[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

/** One line of the plugin's own words, for a place a heading or list could be faked from a newline. */
const oneLine = (text: string): string => text.replace(/\s+/gu, ' ').trim();

const bullets = (items: readonly string[]): string =>
  items.length === 0 ? '_none_' : items.map(item => `- ${item.replace(/\s+/gu, ' ')}`).join('\n');

/** One line per file: `path +3 −1`. */
const statLines = (stat: readonly FileStat[]): string =>
  stat.length === 0
    ? '_no file changed_'
    : stat
        .map(file =>
          file.binary ? `- ${file.path} (binary)` : `- ${file.path} +${String(file.added)} −${String(file.removed)}`,
        )
        .join('\n');

/** Where a ferret's name is shown, or the plain truth that the writer is not known. */
const writer = (facts: ReviewFacts): string =>
  facts.changedBy === undefined ? 'someone with access to the folder (not known)' : `the ferret \`${facts.changedBy}\``;

/** The author's version text, for one line of the notice: no line break and no backtick of theirs can shape it. */
const versionText = (version: string): string => clipAtWord(oneLine(version.replaceAll('`', '')), 40);

/** Which plugin this is, in one line: its id, its version and what it replaces. */
const pluginLine = (facts: ReviewFacts): string =>
  `Plugin \`${facts.id}\`${facts.version === undefined ? '' : ` ${versionText(facts.version)}`}${facts.replaces === undefined ? ', new' : `, replaces ${versionText(facts.replaces)}`}`;

/** "Approve the plugin <id>?": the id is cut at a word so the title is at most 50 characters; the version and what it replaces are in the details. */
export function reviewTitle(facts: ReviewFacts): string {
  return `Approve the plugin ${clipAtWord(facts.id, 28)}?`;
}

/** The one agenda ask for a waiting plugin version: what changed first, then the hook points, then every changed line. */
export function reviewAsk(facts: ReviewFacts): RaiseInput {
  // The shape the owner reads, top to bottom: what the author says changed, which files and by how much, then who, then the rest.
  const head = [
    ...(facts.loadsCodeAtRunTime ? [RED_FLAG] : []),
    ...(facts.programs.length > 0 ? [RED_PROGRAMS] : []),
    `${pluginLine(facts)}.`,
    facts.refusal === undefined
      ? `## What changed\nThe author's own words, shown as plain text (nothing in it is a heading or a list of this review):\n${facts.whatChanged === undefined ? '_the author did not say_' : revealInvisible(fenced(facts.whatChanged, 'text'))}`
      : `## Why it cannot be reviewed yet\n${oneLine(facts.refusal)}`,
    `## Files changed\n${statLines(facts.stat)}`,
    `## Who changed it\n${writer(facts)}${facts.author === undefined ? '' : `, written by ${oneLine(facts.author)}`}`,
    ...(facts.advice.length === 0
      ? []
      : [
          `## Worth a look\nPatterns the daemon noticed in the source. They are advice: what runs is the built file, and a build that reads anything outside this folder is refused. The built file is also read for run-time loads and started programs; that reading is best-effort.\n${bullets(facts.advice.map(revealInvisible))}`,
        ]),
    `## Where it hooks in\n${bullets(facts.hookPoints)}`,
    `## Programs it can start\n${bullets(facts.programs)}`,
    facts.osLimits
      ? '## OS limits\nthe author asked for them; this build records the request and enforces nothing yet'
      : '',
    `## What approving means\n${PLUGIN_TRUST_SENTENCE}\n\n${APPROVING_DETAIL}`,
  ].filter(part => part !== '');
  const prefix = `${head.join('\n\n')}\n\n## Full diff\n`;
  const room = Math.max(0, CONTEXT_LIMIT - prefix.length - 200);
  const diff =
    facts.diff.length <= room
      ? facts.diff
      : `${facts.diff.slice(0, room)}\n… (cut: the rest is in \`fy plugin inspect ${facts.id} --diff\`)`;
  return {
    kind: 'task',
    title: reviewTitle(facts),
    why: `${facts.changedBy === undefined ? 'Someone' : 'A ferret'} saved ${facts.replaces === undefined ? 'a new plugin' : 'a new version'}. ${facts.replaces === undefined ? 'It does not run' : 'The old version keeps running'} until you approve.\n- ${pluginLine(facts)}`,
    howToResolve:
      'Open Settings › Plugins, read the diff and press Approve (it asks for your passkey). A ferret cannot approve.',
    context: `${prefix}${fenced(diff, 'diff')}`,
    urgency: 2,
    // The ferret that saved it has the question in its list; the owner alone answers it.
    about: facts.changedBy === undefined ? { kind: 'machine' } : { kind: 'ferret', ref: facts.changedBy },
    raisedBy: 'daemon',
  };
}
