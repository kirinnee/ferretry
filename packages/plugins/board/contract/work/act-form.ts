/**
 * THE WORDS ABOUT AN ACT'S `Steps` SECTION, in one place: the template hint and the approval sentence say the same form, so
 * neither can drift from the reader (`actStepsOf` in `spec-facts.ts`, which reads the section scanner's own line
 * classification: the ONE reader of the section, shared by the approval input and, through the same scanner, the validator).
 *
 * The form is STRICT. An act counts as REVERSIBLE only when its `## Steps` section is numbered steps and each step is
 * followed by its own `Undo: <instruction>` line (a real instruction: not empty, not `none`, `n/a`, `not applicable`, `TBD` or nothing but punctuation), with an optional
 * `Check: <how you know it worked>` line. Anything else (a fenced or prose step, a step without its `Undo:` line, a line that
 * says it cannot be undone, a step written as an indented code block, a second `## Steps` section) is NOT reversible, so the owner is asked. No word such as "rollback" or "revert" is ever read as an
 * undo: only the labelled line is.
 */

/** One example of a section in the strict form, as a spec writes it. */
const ACT_EXAMPLE =
  '1. Publish the announcement to the status page.\n   Check: the page shows the notice.\n   Undo: delete the notice from the status page.\n2. Email the subscribers.\n   Undo: send a correction email.';

/** What the template tells a ferret to write under `## Steps`. */
export const ACT_STEPS_HINT = `Write numbered steps. Under each step write its own \`Undo: <instruction>\` line (a real instruction: not empty, not none, n/a, not applicable or TBD) and optionally a \`Check: <how you know it worked>\` line. A step without its Undo line, or any other shape (a code block, a paragraph, steps split across two Steps sections), is not reversible and asks the owner. Example:\n${ACT_EXAMPLE}`;

/** What the lead and the owner read when an act's `Steps` section is not in the strict form. */
export const ACT_NOT_STRICT_SENTENCE =
  'an act is reversible only when its Steps are numbered and each step has its own `Undo: <instruction>` line (a real instruction, not none, n/a or TBD); these are not in that form, so it asks you';
