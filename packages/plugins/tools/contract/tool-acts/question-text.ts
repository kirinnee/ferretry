import { clipAtWord, ferretInTitle, NOTICE_TITLE_LENGTH, type RaiseInput } from '@ferretry/core-asks/contract/v2';
import { type LongerChoice, TOOL_NO, TOOL_ONCE } from './choices.ts';
import type { ActKind } from './kinds.ts';
import { argText, block, code } from './shown.ts';

/** What the question needs of the check's own question; kept apart so this file reads without the daemon. */
export interface QuestionFacts {
  readonly program: string;
  readonly args: readonly string[];
  readonly project: string;
  /** The project's name, as a person knows it; the id when it is not known. */
  readonly projectName?: string | undefined;
  readonly install: string;
  readonly ferretName: string | undefined;
  readonly kind: ActKind;
  readonly words: string;
  /** `address/namespace` (or `address/(cluster-wide)`); `undefined`: it could not be read. */
  readonly target: string | undefined;
  /** The cluster's address as it was read: where the namespaces stand in a file, it is all that is known of where. */
  readonly cluster?: string | undefined;
  /** Something that looked like a secret was hidden in the command or a file shown here. */
  readonly masked?: boolean;
  readonly files: readonly {
    readonly name: string;
    readonly bound: boolean;
    readonly secret?: boolean;
    readonly text?: string;
  }[];
  readonly longer: readonly LongerChoice[] | undefined;
}

const DEED: Readonly<Record<ActKind, string>> = {
  look: 'look at something',
  change: 'change something',
  keys: 'read a password or a key',
  delete: 'delete something',
  unknown: 'run a command Ferretry does not know',
};

/** What a title says a ferret wants: short, so the whole title stays within what a notice's title may say. */
const TITLE_DEED: Readonly<Record<ActKind, string>> = {
  look: 'look at something',
  change: 'change something',
  keys: 'read a key',
  delete: 'delete something',
  unknown: 'run a new command',
};

/** Tabs a question may hold beyond the command (Asks takes 6). */
const FILE_TABS = 5;
/** The files that get a line of their own in the question; the rest are counted. */
const FILE_LINES = 5;

/** "<ferret> wants to <deed> with <tool>": a long name is cut first, so the tool and the deed always stand in the title. */
function titleOf(facts: Pick<QuestionFacts, 'ferretName' | 'kind' | 'program'>): string {
  const rest = ` wants to ${TITLE_DEED[facts.kind]} with ${facts.program}`;
  const who = clipAtWord(ferretInTitle(facts.ferretName), Math.max(8, NOTICE_TITLE_LENGTH - rest.length));
  return clipAtWord(`${who}${rest}`, NOTICE_TITLE_LENGTH);
}

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** A long path cut in the MIDDLE, so the file's own name stays at its end. */
function middle(text: string, room: number): string {
  if (text.length <= room) return text;
  const head = Math.max(1, Math.floor((room - 1) / 3));
  return `${text.slice(0, head)}…${text.slice(-(room - 1 - head))}`;
}

/** A tab's name for file number `n`: unique by its number (two files may begin alike), the file's own name kept, at most 32 characters (the most Asks takes for a tab's name). */
function fileTab(n: number, name: string, tail: string): string {
  const front = `${String(n)}. `;
  const back = `, ${tail}`;
  return `${front}${middle(name, 32 - front.length - back.length)}${back}`;
}

/** The cluster's address and the namespace, each whole. */
function whereWords(target: string | undefined, cluster?: string): string {
  if (target === undefined && cluster !== undefined)
    return `- On ${code(cluster)}, which namespace it acts in is written in the file`;
  if (target === undefined) return '- Where it acts could not be read, so this yes is for once only.';
  const slash = target.lastIndexOf('/');
  const place = target.slice(slash + 1);
  return `- On ${code(target.slice(0, slash))}, ${place === '(cluster-wide)' ? 'the whole cluster' : `namespace ${code(place)}`}`;
}

/** The question as Asks takes it. Everything of the ferret's (the command, a file) is code; the lines before it are the daemon's own. */
export function raiseOf(facts: QuestionFacts): RaiseInput {
  const who = facts.ferretName === undefined ? 'A ferret' : clip(facts.ferretName, 24);
  const command = [facts.program, ...facts.args].map(argText).join(' ');
  const lines: string[] = [
    `**Allowing this lets the ferret ${DEED[facts.kind]}.**\n`,
    whereWords(facts.target, facts.cluster),
    `- With the ${code(facts.install)} login of the project ${code(clip(facts.projectName ?? facts.project, 60))}`,
  ];
  const tabs: { name: string; body: string }[] = [{ name: 'Exact command', body: block(command) }];
  const fileLines: string[] = [];
  for (const [index, file] of facts.files.slice(0, FILE_LINES).entries()) {
    if (!file.bound || file.text === undefined) {
      fileLines.push(
        `- ${code(clip(file.name, 60))}: ${file.secret === true ? 'it holds a Secret, so its content is not shown' : 'its content is not shown (a folder, an address, or too large)'}. This yes is for once only.`,
      );
      continue;
    }
    if (file.secret === true) {
      fileLines.push(
        `- ${code(clip(file.name, 60))}: it holds a Secret: only its names are shown, every value and note is hidden. A yes counts for the whole real file.`,
      );
      if (tabs.length <= FILE_TABS)
        tabs.push({ name: fileTab(index + 1, file.name, 'names only'), body: block(file.text) });
      continue;
    }
    const split = file.text.split('\n');
    // A text that ends in a line break has no further empty line: the count is of real lines.
    const all = split.length > 1 && split[split.length - 1] === '' ? split.slice(0, -1) : split;
    const bytes = new TextEncoder().encode(file.text).length;
    // ONE name for the line that names the tab and for the tab itself (a long file name is cut once, the same way).
    const tabName = fileTab(index + 1, file.name, `${all.length} lines`);
    fileLines.push(
      `- ${code(clip(file.name, 60))}: ${all.length} lines, ${bytes} bytes, whole under the tab “${tabName}”. A yes counts for this content only.`,
    );
    if (tabs.length <= FILE_TABS) tabs.push({ name: tabName, body: block(file.text) });
  }
  if (facts.files.length > FILE_LINES)
    fileLines.push(
      `- ${facts.files.length - FILE_LINES} more files: their content is not shown, and this yes is for once only.`,
    );
  if (facts.masked === true) lines.push('- A value that looked like a secret is hidden in what is shown here.');
  const inView = command.length <= 300;
  lines.push(`\n${block(inView ? command : `${command.slice(0, 299)}…`)}`, ...fileLines);
  if (!inView) lines.push('The command is long: it stands whole under “Exact command”.');
  const longer = facts.longer ?? [];
  return {
    kind: 'choice',
    title: titleOf(facts),
    why: clip(lines.join('\n'), 2_000),
    tabs,
    options: [
      { label: TOOL_ONCE },
      { label: TOOL_NO },
      ...longer.map(choice => ({
        label: choice.label,
        group: choice.group,
        pick: [...choice.pick] as [string, string],
      })),
    ],
    urgency: 2,
    raisedBy: 'daemon',
  } as RaiseInput;
}
