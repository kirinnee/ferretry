/**
 * THE SHARED ACTION PULLS PROVIDES (§5.2, S15; `shell.hooks`): which page of this app a github.com link leads to. The app's own link reads
 * it (`packages/app/src/links/own-pages.tsx` owns the full shape); without Pulls every such link is an ordinary outside link.
 */

export const PULLS_OWN_PAGES_HOOK = 'pulls.own-pages' as const;

const HAS = ['claims', 'version', 'find', 'watch'] as const;

/** The hooks Pulls provides, by name, each with the narrowing that says a value has the hook's shape. */
export const PULLS_PROVIDED_APP_HOOKS = {
  [PULLS_OWN_PAGES_HOOK]: (
    value: unknown,
  ): value is Readonly<Record<(typeof HAS)[number], (...given: never[]) => unknown>> =>
    typeof value === 'object' &&
    value !== null &&
    HAS.every(name => typeof (value as Partial<Record<string, unknown>>)[name] === 'function'),
} as const;
