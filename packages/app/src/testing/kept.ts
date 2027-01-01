import { KeptAnswers, noteClientKept } from '../kept/kept-answers.ts';

/**
 * Gives a suite's client the memory the shell gives every client it makes, and answers how to put something into it: what the device kept of
 * an earlier opening, so a suite can show what stands at the press while the machine has not answered yet.
 */
export function keepsAnswers(client: object) {
  const kept = new KeptAnswers(() => 'page', undefined);
  noteClientKept(client, kept);
  return async (route: string, params: Readonly<Record<string, string>>, body: unknown): Promise<void> =>
    await kept.keep(route, { params }, body, kept.stamp(route, { params }));
}
