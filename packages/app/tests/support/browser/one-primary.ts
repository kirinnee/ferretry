import type { Page } from 'playwright-core';

/**
 * Onboarding §3.4 rule 1, as a check: ONE primary per view. Counts the primary buttons a person can see inside `scope` (the whole
 * page by default): `[data-variant='primary']` that is rendered, not `hidden`, and takes up room. A step page and a dialog each
 * answer with exactly one.
 */
export async function onePrimary(
  page: Page,
  scope = 'body',
): Promise<{ readonly count: number; readonly labels: string[] }> {
  const labels = await page.locator(`${scope} .kt-btn[data-variant='primary']:visible`).allInnerTexts();
  return { count: labels.length, labels };
}

/** The assertion form: throws a sentence naming each primary it found when there is not exactly one. */
export async function expectOnePrimary(page: Page, scope = 'body'): Promise<void> {
  const { count, labels } = await onePrimary(page, scope);
  if (count !== 1)
    throw new Error(
      `expected ONE primary in ${scope}, found ${count}: ${labels.map(l => `"${l}"`).join(', ') || 'none'}`,
    );
}
