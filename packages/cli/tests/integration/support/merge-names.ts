/** The made-up pull request both sides name: the test, and the stand-in GitHub inside the daemon's own process (which has no test runner). */
export const REPO = 'acme/orchard';
export const NUMBER = 12;
/** The commit the stand-in GitHub says the pull request is at, and the one the judge passed. */
export const HEAD = 'a'.repeat(40);
/** Two Markdown files of it, too long to be checked in one piece: one of plain writing, one that holds the account's own token. */
export const LONG_FILE = 'docs/beds.md';
export const TOKEN_FILE = 'docs/notes.md';
export const longText = (): string =>
  Array.from(
    { length: 3200 },
    (_, at) => `Bed ${String(at)}: water at ${String(at % 24)}:00, see [the plan](plan-${String(at)}.md).`,
  ).join('\n');
/** The newest commit of its default branch. */
export const MAIN = 'b'.repeat(40);
