/**
 * THE LINE UNDER A FERRET ON A PROJECT'S OVERVIEW (`projects.ferret-pr`, given by name: the name and the shape are the whole
 * agreement): the PR the ferret's branch has and how its checks stand, in a few words. A ferret with no PR, or one whose PR could not
 * be read, has no line: nothing is guessed.
 */
import { type FerretPull, PullsChanged } from '../../../contract/index.ts';
import { type PullsClient, pullsApi } from '../../lib/client.ts';

const CI_WORDS = {
  none: 'no checks',
  queued: 'checks queued',
  running: 'checks running',
  passing: 'checks pass',
  failing: 'CI fails',
  cancelled: 'checks cancelled',
} as const;

/** "PR #9 · checks pass", "PR #9 merged"; nothing for an answer that names no PR. */
export function ferretPrLine(answer: FerretPull | undefined): string | undefined {
  if (answer === undefined || answer.outcome !== 'pull') return undefined;
  if (answer.state === 'merged') return `PR #${String(answer.number)} merged`;
  if (answer.state === 'closed') return `PR #${String(answer.number)} closed`;
  return `PR #${String(answer.number)} · ${CI_WORDS[answer.ci]}`;
}

/** The provider Projects reads: one read of the daemon per ask; a failed read is no line. */
export const ferretPrFor = (client: PullsClient) => ({
  pr: async (ferret: string): Promise<string | undefined> =>
    ferretPrLine(await pullsApi(client).forFerret({ params: { ferret }, quiet: true })),
  // The strip in the chat reads again at `pulls.changed`; so does this line, once per change and never on a timer.
  subscribe: (listener: () => void): (() => void) =>
    client.subscribe?.(PullsChanged, () => listener()) ?? (() => undefined),
});
