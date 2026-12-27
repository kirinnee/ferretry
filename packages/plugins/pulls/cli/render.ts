/** `fy pr status` as words. Pure: an answer in, lines out. A stranger's text is never in an answer, so none is printed. */
import type { FerretPull } from '../contract/index.ts';
import { PULLS_CODES } from '../contract/index.ts';
import { mainLine, plainBranch, redMainCommands } from './project-lines.ts';

const REVIEW: Readonly<Record<string, string>> = {
  none: 'no review yet',
  review_required: 'review asked',
  approved: 'approved',
  changes_requested: 'changes requested',
};

/** The command that prints a failed job's log through Ferretry's `gh`. */
export const logCommand = (jobId: string): string => `gh run view --job ${jobId} --log-failed`;

export function statusLines(answer: FerretPull): readonly string[] {
  switch (answer.outcome) {
    case 'unavailable':
      return [answer.message];
    case 'none':
      if (answer.main !== undefined)
        return [
          `${answer.repo.owner}/${answer.repo.name} is on ${answer.branch}, its default branch: it has no PR of its own.`,
          mainLine(answer.main),
          ...redMainCommands(answer.main),
        ];
      return [
        `No PR for ${answer.branch} yet.`,
        `Push it (git push -u origin HEAD), then: gh pr create --head ${plainBranch(answer.branch) ?? '<branch>'} --title "…" --body "…"`,
      ];
    case 'unknown':
      return [
        answer.code === PULLS_CODES.paused
          ? 'GitHub is paused to stay inside the rate limit. Try again in a minute.'
          : 'GitHub did not answer for this branch. Try again in a minute.',
        ...(answer.main === undefined ? [] : [mainLine(answer.main)]),
      ];
    case 'pull': {
      const { checks } = answer;
      const lines = [
        `PR #${answer.number} (${answer.state}) · review: ${REVIEW[answer.review] ?? answer.review} · CI: ${answer.ci}`,
        answer.url,
        `branch ${answer.branch} · head ${answer.headSha.slice(0, 7)}`,
        `checks: ${checks.passed} passed, ${checks.failed} failed, ${checks.running} running, ${checks.queued} queued (${checks.total} total)`,
      ];
      if (answer.failedJobs.length > 0) {
        lines.push('failed jobs:');
        for (const job of answer.failedJobs) lines.push(`  ${job.id}  ${job.name}`);
        lines.push('next: fy pr logs   (or --job <id>)');
      } else if (answer.ci === 'running' || answer.ci === 'queued')
        lines.push('CI is still going: look again shortly.');
      return lines;
    }
  }
}
