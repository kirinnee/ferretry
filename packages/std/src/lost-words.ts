/**
 * WORDS A YAML FILE WOULD LOSE WITHOUT A WORD. `premise: see #T3 for the rules` is, to YAML, the text "see" and a comment: the rest is gone and
 * no parser says so. Where `fy` reads a document a FERRET wrote (an item, a topic, a task's patch) such a line is refused and named. The
 * machine's own configuration files are never read through this: a person's note there may say anything.
 */
import { Lexer } from 'yaml';

/** The lexer's own marks: they stand for nothing in the text. A text without quotes comes straight after {@link SCALAR}. */
const SCALAR = '\x1f';
const MARKS = new Set([SCALAR, '\x02', '\x18']);

/** After a value: a `#` with no space behind it (`#T3`, `#12`). `# like this` is a comment somebody meant. */
const GLUED = /^#[^\s#]/u;
/** In any comment, also one on its own line (a long text goes on there): a topic. */
const TOPIC = /#[Tt][1-9]\d*\b/u;

/** The first line of `text` whose words YAML would drop as a comment, said with the cure; `undefined` when none is lost. */
export function lostWordsIn(text: string): string | undefined {
  let at = 0;
  let before = '';
  for (const lexeme of new Lexer().lex(text)) {
    if (!MARKS.has(lexeme)) {
      if (lexeme.startsWith('#') && before !== SCALAR) {
        const lineStart = text.lastIndexOf('\n', at - 1) + 1;
        const alone = text.slice(lineStart, at).trim() === '';
        const word =
          TOPIC.exec(lexeme)?.[0] ?? (alone ? undefined : GLUED.test(lexeme) ? lexeme.split(/\s/u)[0] : undefined);
        if (word !== undefined)
          return `line ${String(text.slice(0, at).split('\n').length)}: YAML reads ${word.slice(0, 40)} as a comment, so the words from the # on would be lost. Put the text in quotes, or under a | line. Nothing was written.`;
      }
      at += lexeme.length;
    }
    before = lexeme;
  }
  return undefined;
}
