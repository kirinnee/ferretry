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
    state: { load: real.state.load.bind(real.state), hold: real.state.hold.bind(real.state), save: async () => {} },
    fy: {
      send: async (lead, kind, message) => (say(`fy send ${lead} --kind ${kind} "${message}"`), true),
      agenda: async input => say(`fy agenda add "${input.title}": ${input.ask}`),
      boardStatus: async (task, line) => say(`fy task ${task} status → ${line}`),
      boardLink: async (task, url) => say(`fy task link ${task} --pr ${url}`),
    },
    git: {
      fetch: async () => say('git fetch'),
      baseSha: real.git.baseSha.bind(real.git),
      reachOf: real.git.reachOf.bind(real.git),
      packages: real.git.packages.bind(real.git),
      fixTrailer: real.git.fixTrailer.bind(real.git),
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
      snapshot: real.gh.snapshot.bind(real.gh),
      prStates: real.gh.prStates.bind(real.gh),
      highestTrainNumber: real.gh.highestTrainNumber.bind(real.gh),
      failureReport: real.gh.failureReport.bind(real.gh),
      vcpuMinutes: real.gh.vcpuMinutes.bind(real.gh),
      reportData: real.gh.reportData.bind(real.gh),
      findTrainPr: real.gh.findTrainPr.bind(real.gh),
      // Downloading an artifact writes temporary files. Defer this read in a dry run too.
      bisectResult: async run => (say(`read targeted result of run ${run} (artifact download deferred)`), 'running'),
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
