import type { RaiseInput } from '@ferretry/core-asks/contract/v2';
import { type LongerChoice, TOOL_NO, TOOL_ONCE } from './choices.ts';
import type { ActKind } from './kinds.ts';
import { argText, block, code } from './shown.ts';

/** What the question needs of the check's own question; kept apart so this file reads without the daemon. */
export interface QuestionFacts {
  readonly program: string;
  readonly args: readonly string[];
  readonly project: string;
  readonly install: string;
  readonly ferretName: string | undefined;
  readonly kind: ActKind;
  readonly words: string;
  /** `address/namespace` (or `address/(cluster-wide)`); `undefined`: it could not be read. */
  readonly target: string | undefined;
  readonly files: readonly { readonly name: string; readonly bound: boolean; readonly text?: string }[];
  readonly longer: readonly LongerChoice[] | undefined;
}

const DEED: Readonly<Record<ActKind, string>> = {
  look: 'look at something',
  change: 'change something',
  keys: 'read a password or a key',
  delete: 'delete something',
  unknown: 'run a command Ferretry does not know',
};

const TITLE_CHARS = 60;

/** Tabs a question may hold beyond the command (Asks takes 6). */
const FILE_TABS = 3;

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** The cluster's address and the namespace, each whole. */
export function whereWords(target: string | undefined): string {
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
    `**${facts.words}**\n`,
    whereWords(facts.target),
    `- With the ${code(facts.install)} login of ${code(facts.project)}`,
  ];
  const tabs: { name: string; body: string }[] = [{ name: 'Exact command', body: block(command) }];
  for (const file of facts.files) {
    if (!file.bound || file.text === undefined) {
      lines.push(
        `- ${code(file.name)}: its content is not shown (a folder, an address, or too large). This yes is for once only.`,
      );
      continue;
    }
    const all = file.text.split('\n');
    const bytes = new TextEncoder().encode(file.text).length;
    lines.push(
      `- ${code(file.name)}: ${all.length} lines, ${bytes} bytes, whole under “Show all ${all.length} lines”. A yes counts for this content only.`,
    );
    if (tabs.length <= FILE_TABS)
      tabs.push({ name: clip(`Show all ${all.length} lines of ${file.name}`, 40), body: block(file.text) });
  }
  const inView = command.length <= 400;
  lines.push(`\n${block(inView ? command : `${command.slice(0, 399)}…`)}`);
  if (!inView) lines.push('The command is long: it stands whole under “Exact command”.');
  const longer = facts.longer ?? [];
  return {
    kind: 'choice',
    title: clip(`${who} wants to ${DEED[facts.kind]} with ${facts.program}`, TITLE_CHARS + 20),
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
