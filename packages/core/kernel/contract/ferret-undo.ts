/**
 * UNDO AFTER A YES TO A FERRET'S ASK (docs/config-files.md "A ferret asks for a plugin or a setting"). For {@link UNDO_WINDOW_MS} after the yes
 * the daemon keeps what each file said before, and a press puts it back. What can leave a person unable to read or reach the app goes back by
 * itself unless they keep it: ONE TABLE says which ({@link BLINDING}); a file or plugin nobody put there is never put back by itself.
 */
import { z } from 'zod';

/** How long the earlier values are kept after a yes, and how long the Undo line stands. */
export const UNDO_WINDOW_MS = 10_000;

/**
 * WHAT CAN BLIND THE APP: how it looks and where its parts are (a theme with unreadable colours, a layout without the way to Settings). Only
 * these go back by themselves after {@link UNDO_WINDOW_MS}, and only when the way back narrows (the writer says so); everything else
 * gets the Undo line and nothing more. A new file or plugin is NOT blinding until it is put here on purpose.
 */
export const BLINDING = {
  /** Settings files, by exact path. */
  files: ['layout.yaml'],
  /** Folders of settings files, one level: `layouts/<name>.yaml`. */
  folders: ['layouts', 'themes'],
  /** Plugins by id: the one that holds the app's looks. */
  plugins: ['layouts'],
} as const;

/** Whether a change to this settings file can blind the app. */
export const blindingFile = (path: string): boolean => {
  if ((BLINDING.files as readonly string[]).includes(path)) return true;
  const cut = path.indexOf('/');
  if (cut < 0 || !path.endsWith('.yaml')) return false;
  return (BLINDING.folders as readonly string[]).includes(path.slice(0, cut)) && !path.slice(cut + 1).includes('/');
};

/** Whether switching this plugin can blind the app. */
export const blindingPlugin = (id: string): boolean => (BLINDING.plugins as readonly string[]).includes(id);

/**
 * The Undo line of one change, as the card draws it. `return`: the look goes back by itself when `leftMs` is out, unless the person keeps it.
 * `passkey`: the way back loosens something, so the press asks for the passkey (and nothing goes back by itself). Never any file text.
 */
export const FerretUndoViewSchema = z.looseObject({
  /** Names exactly this line: a press carries it, and a press with another one changes nothing. */
  etag: z.string().min(1),
  kind: z.enum(['undo', 'return']),
  /** The seconds left, counted by the daemon when this was read. */
  leftMs: z.number().int().min(0),
  passkey: z.boolean(),
  /** What a press does, in words; says honestly when a restart is needed too. */
  words: z.string(),
});
export type FerretUndoView = z.infer<typeof FerretUndoViewSchema>;

export const FerretUndoBodySchema = z.strictObject({
  id: z.string().min(1).max(64),
  /** Names exactly what the card showed: a press with another etag changes nothing. */
  etag: z.string().min(1).max(128),
  answer: z.enum(['undo', 'keep']),
});
export const FerretUndoAnswerSchema = z.looseObject({
  outcome: z.enum(['undone', 'kept']),
  restartNeeded: z.boolean(),
  says: z.string(),
  /** The titles of what the press was about (what the security log names). */
  names: z.array(z.string()).optional(),
});
