/**
 * THE SHARED ACTION UL PROVIDES (`scripts/validate/app-hooks.ts`): one provider, one reader, the shell's prose door
 * (`packages/app/src/prose/shown-words.tsx`). With UL off, paused or absent the shell draws every text as it was.
 */
const WORDS_HOOK = 'ul.words' as const;

export const UL_PROVIDED_APP_HOOKS = {
  [WORDS_HOOK]: (value: unknown): boolean =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { read?: unknown }).read === 'function' &&
    typeof (value as { watch?: unknown }).watch === 'function',
} as const;
