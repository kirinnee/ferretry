/**
 * SIGNS NOBODY SEES. Some characters draw nothing by themselves: controls, joiners, selectors, the marks that turn a line round, the empty braille cell.
 * A text a person reads and answers for must not carry them unsaid. This says which ones they are, once, for every place that shows such a text.
 *
 * What needs one to be drawn right keeps it: a joined emoji with its skin and its look, a digit in its key, and ONE joiner behind a letter of a script
 * whose letters take another shape beside it. A second one there, or one behind any other sign, carries something nobody sees. Pure and total.
 */

/** One emoji as it is drawn: a picture, its skin, how it is shown. */
const EMOJI = String.raw`\p{Extended_Pictographic}\p{Emoji_Modifier}?[\ufe0e\ufe0f]?`;
/** The scripts whose letters take another shape beside a joiner. */
const JOINING = [
  'Arabic',
  'Syriac',
  'Mongolian',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Khmer',
  'Myanmar',
]
  .map(script => `\\p{Script_Extensions=${script}}`)
  .join('');
/** Some of these count as a letter of a script above, so a letter that keeps its joiner is asked for this too. */
const NOTHING_DRAWN = String.raw`\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800`;
/** First what stays whole although a part of it draws nothing by itself (line ends and the tab too), then every sign that draws nothing. */
const DRAWN_OR_UNSEEN = new RegExp(
  String.raw`(${EMOJI}(?:\u200d${EMOJI})*|[0-9#*]\ufe0f\u20e3|(?![${NOTHING_DRAWN}])[${JOINING}][\u200c\u200d]|[\n\r\t])|[${NOTHING_DRAWN}]`,
  'gu',
);

/** The text with every sign nobody sees put as `say` writes it. */
export const saidUnseen = (text: string, say: (sign: string) => string): string =>
  text.replace(DRAWN_OR_UNSEEN, (sign: string, drawn: string | undefined) => drawn ?? say(sign));

/** The text with every such sign by its number, `<U+200B>`: nothing in it is unseen any more. */
export const everySignSeen = (text: string): string =>
  saidUnseen(text, sign => `<U+${(sign.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`);
