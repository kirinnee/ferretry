/**
 * `--dry-run`: the same cutter over ports whose WRITES are replaced by a log line. Reads still happen (they cost API
 * calls, never change anything), so the plan printed is the plan a real tick would execute at its first write; steps
 * that need a write's result (a train PR number, a probe's run id) continue with a placeholder.
 *
 * What it cannot show: whether a merge would conflict (the build is not attempted), and anything after a write that
 * would change what GitHub says next.
 */
import type { Ports } from './ports.ts';

export function dryRun(real: Ports): Ports {
  const say = (what: string): void => real.log(`would: ${what}`);
  let counter = 0;
  return {
    ...real,
    state: { ...real.state, save: async () => {} },
    fy: {
      send: async (lead, kind, message) => (say(`fy send ${lead} --kind ${kind} "${message}"`), true),
      agenda: async input => say(`fy agenda add "${input.title}": ${input.ask}`),
      boardStatus: async (task, line) => say(`fy task ${task} status → ${line}`),
      boardLink: async (task, url) => say(`fy task link ${task} --pr ${url}`),
    },
    git: {
      ...real.git,
      build: async plan => (
        say(
          `build train/${plan.n} on ${plan.baseSha.slice(0, 8)}: ${plan.members.map(m => `#${m.pr}`).join(' ')} (conflicts are only found for real)`,
        ),
        { merged: plan.members.map(m => ({ pr: m.pr, mergeSha: 'dry-run' })), conflicts: [], fixConflicts: [] }
      ),
      commitManifest: async () => 'dry-run-head',
      publish: async branch => say(`push ${branch}`),
      buildProbe: async plan => (
        say(`build and push probe ${plan.k} of train ${plan.n}`),
        { ref: `train-probe/${plan.n}-${plan.k}`, sha: 'dry-run-probe' }
      ),
      deleteBranches: async refs => say(`delete ${refs.join(' ')}`),
      fastForwardCutter: async () => (say('fast-forward the cutter worktree'), 'unchanged'),
    },
    gh: {
      ...real.gh,
      rerunFailedJobs: async runId => say(`rerun failed jobs of run ${runId}`),
      dispatchBisect: async input => (
        say(
          `dispatch the targeted run on ${input.ref.slice(0, 8)} (${input.tier}, ${input.label}): ${input.files.length} file(s)`,
        ),
        --counter
      ),
      openTrainPr: async input => (
        say(`open PR ${input.branch} → ${input.base}: ${input.title}`), { number: 0, url: '(dry run: no PR)' }
      ),
      editPr: async (number, edit) => say(`edit #${number}: ${Object.keys(edit).join(', ')}`),
      closePr: async number => say(`close #${number}`),
      comment: async (number, body) => say(`comment on #${number}: ${body.replaceAll('\n', ' ')}`),
      addLabels: async (number, labels) => say(`label #${number} +${labels.join(' +')}`),
      removeLabels: async (number, labels) => say(`label #${number} -${labels.join(' -')}`),
      mergePr: async number => say(`merge #${number}`),
    },
  };
}
