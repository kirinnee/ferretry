import type { Masker } from '../../../../daemon/lib/tail/conversation.ts';

/** A position-aware literal masker double. It records one scan over the original, never over replacement text. */
export const literalMasker = (replacement = '***'): Masker => ({
  longest: 9,
  mask: text => text.replaceAll('sk-secret', replacement),
  maskPartial: (text, visibleThrough) => {
    let result = '';
    let from = 0;
    for (const match of text.matchAll(/sk-secret/g)) {
      if (match.index >= visibleThrough) break;
      result += text.slice(from, match.index);
      if (match.index + match[0].length > visibleThrough) return result;
      result += replacement;
      from = match.index + match[0].length;
    }
    return result + text.slice(from, visibleThrough);
  },
});
