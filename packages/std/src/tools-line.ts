import { z } from 'zod';

/**
 * WHAT A COMPUTER SAYS ABOUT ITS TOOLS WHERE A PERSON LOOKS FIRST (shared by the app and `fy`, which may not import a plugin): the app's first page ("Needs you") and `fy daemon status`. ONE line,
 * ONLY while tmux is missing, because with no tmux no ferret can start. Both read `GET /v1/onboarding/tools` and decide here, as a pure
 * function, so the two say the same sentence and a daemon that answers more (or less) than this knows never breaks either: only each
 * row's `id`, `state` and `hand` are read, nothing else.
 *
 * git and Google Chrome are named only beside a missing tmux ("missing too"). Chrome alone has its own question already, and git alone
 * stops nothing, so neither earns a line of its own. It goes by itself when tmux is there; there is nothing to dismiss.
 */
const ViewSchema = z.looseObject({
  tools: z.array(z.looseObject({ id: z.string(), state: z.string(), hand: z.string().min(1).optional() })),
});

/** What the line says. */
export interface ToolsLine {
  readonly title: string;
  /** The second sentence: what else is missing, and where it is put right. */
  readonly why: string;
  /** The ONE line to run in a terminal (the missing tools' own lines joined by " ; "), when the computer gave them. */
  readonly hand?: string;
}

const NAMES: Readonly<Record<string, string>> = { git: 'git', chrome: 'Google Chrome' };

/**
 * The line for what the computer said, `undefined` for no line: tmux is there, the answer could not be read, or the computer did not say
 * (`unknown` is not "missing": nothing is claimed that was not heard).
 */
export function toolsLine(answer: unknown): ToolsLine | undefined {
  const view = ViewSchema.safeParse(answer);
  if (!view.success) return undefined;
  const row = (id: string) => view.data.tools.find(each => each.id === id);
  if (row('tmux')?.state !== 'missing') return undefined;
  const alsoMissing = Object.keys(NAMES).filter(id => row(id)?.state === 'missing');
  const names = alsoMissing.map(id => NAMES[id] ?? id);
  const hands = ['tmux', ...alsoMissing].flatMap(id => row(id)?.hand ?? []);
  return {
    title: 'No ferret can start yet: tmux is missing.',
    why:
      names.length === 0
        ? 'Settings, Computer tools installs it, or shows the line to run.'
        : `${names.join(' and ')} ${names.length === 1 ? 'is' : 'are'} missing too. Settings, Computer tools installs them, or shows the lines to run.`,
    ...(hands.length === 0 ? {} : { hand: hands.join(' ; ') }),
  };
}

/** The lines `fy daemon status` prints for it (the label column is 9 wide, as the others), or none. */
export const toolsLineWords = (line: ToolsLine | undefined): readonly string[] =>
  line === undefined
    ? []
    : [
        `tools    ${line.title} ${line.why}`,
        ...(line.hand === undefined ? [] : [`         Or in a terminal: ${line.hand}`]),
      ];
