/**
 * The one sentence a Codex or Kiro ferret in the person's OWN home folder gets beside the refusal (docs/repo-trust.md › Your own
 * home folder): those programs read the person's own settings by themselves and Ferretry cannot leave them out, so they are
 * asked about as ever, and the person is told why. Claude Code in the home folder is asked nothing, so it has no sentence.
 *
 * It rides at the END of `read.line` (no wire field), so the refusal, the panel and the ask can all carry it:
 * {@link ownHomeNoteIn} finds it in a line, for a surface that composes its own text from the read.
 */
import type { RepoFilesFamily } from './surface.ts';

const PROGRAM = { codex: 'Codex', kiro: 'Kiro' } as const;

/** The sentence for a family that reads the home's files itself; `undefined` for Claude (it is not asked at all there). */
export function ownHomeNote(family: RepoFilesFamily): string | undefined {
  if (family === 'claude') return undefined;
  const name = PROGRAM[family];
  return `This is your home folder, so these are your own ${name} settings. ${name} reads them by itself and Ferretry cannot leave them out.`;
}

/** The sentence a read's `line` ends with, or `undefined` when it carries none. */
export function ownHomeNoteIn(line: string | undefined): string | undefined {
  return (['codex', 'kiro'] as const)
    .map(family => ownHomeNote(family) as string)
    .find(note => line?.endsWith(note) === true);
}
