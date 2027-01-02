import { dirname, resolve } from 'node:path';
import type { ImportEdge } from '../gen/lib/imports.ts';

/**
 * One test draws a login's number in every place that shows it, side by side, and moves it once. The places belong to three plugins; a
 * stand-in for any of them could not prove that none is left on the old number.
 */
export const ONE_NUMBER_TEST = 'tests/integration/one-number-on-every-page.test.tsx';
export const ONE_NUMBER_FILES: readonly (readonly [string, string])[] = [
  ['@ferretry/plugin-logins', 'app/features/sign-ins-tab.tsx'],
  ['@ferretry/plugin-logins', 'app/home/home-left-panel.tsx'],
  ['@ferretry/plugin-logins', 'app/lib/home-logins-store.ts'],
  ['@ferretry/plugin-runtimes', 'app/hooks/use-usage-rows.ts'],
  ['@ferretry/plugin-usage', 'app/index.ts'],
];

export function oneNumberExemption(edge: ImportEdge): boolean {
  const target = edge.toPkg;
  return (
    edge.fromArea === 'tests' &&
    edge.fromPkg.name === '@ferretry/app' &&
    edge.from === resolve(edge.fromPkg.dir, ONE_NUMBER_TEST) &&
    target !== undefined &&
    ONE_NUMBER_FILES.some(
      ([name, file]) =>
        target.name === name && resolve(dirname(edge.from), edge.specifier) === resolve(target.dir, file),
    )
  );
}
