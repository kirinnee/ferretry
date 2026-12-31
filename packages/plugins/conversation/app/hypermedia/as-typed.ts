/**
 * A PERSON'S OWN WORDS, READY TO BE READ AS DURIAN MARKDOWN. A person types a message, not a document: `2*3*4`, `List<Rose>`, `C:\*` and `&amp;` are
 * letters to them, and Markdown would take some of them away. Those get a backslash before them, which the reader takes off again: what a person sees
 * has every letter they typed, but for the marks that are drawn. Code is left alone: nothing in it is a mark. Pure.
 */
const FENCE = /^(?: {0,3})(`{3,}|~{3,})/u;
const CODE = /(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/gu;
/** A backslash before a sign, a star inside a word, the lines before the name of a file (`__init__.py`), the start of a tag (an address in angle brackets is a link) and a letter written by its name. */
const LETTERS =
  /\\(?=[!-/:-@[-`{-~])|(?<=[\p{L}\p{N}])\*(?=[\p{L}\p{N}])|(?<![\p{L}\p{N}_])__(?=[\p{L}\p{N}_]{1,80}__\.[\p{L}\p{N}])|<(?=[a-z/!?])(?!https?:)|&(?=#?[a-z0-9]{1,32};)/giu;

const letters = (words: string): string => words.replace(LETTERS, found => found.replace(/./gu, '\\$&'));

function line(text: string): string {
  let at = 0;
  let out = '';
  for (const code of text.matchAll(CODE)) {
    out += letters(text.slice(at, code.index)) + code[0];
    at = code.index + code[0].length;
  }
  return out + letters(text.slice(at));
}

export function asTyped(text: string): string {
  let fence: string | undefined;
  return text
    .split('\n')
    .map(each => {
      const mark = FENCE.exec(each)?.[1];
      if (fence !== undefined) {
        if (mark?.startsWith(fence) === true && each.trim() === mark) fence = undefined;
        return each;
      }
      if (mark !== undefined) {
        fence = mark;
        return each;
      }
      return line(each);
    })
    .join('\n');
}
