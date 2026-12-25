/** The start line's words, as a loop says them: written here once, read back in `../rounds/step-failing.ts`. */

/**
 * The start line speaks in a whole phrase ("waits for memory, 2 ahead of it, starts by itself"); what is waited for stands between. Every
 * place that shows it says "waits for" itself, so the phrase whole would say it twice.
 */
export const lineFor = (condition: string): string =>
  condition.replace(/^wait(?:s|ing) for /u, '').replace(/, starts by itself$/u, '');

export const inLine = (waitsFor: string): string => `it stands in line for ${waitsFor}`;
