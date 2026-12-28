/** The first-run import wizard's app actions: its scan, each tool's installed version, and the first-run step it settles. */
import { appAction, manifestFragment } from '@ferretry/kernel/manifest';

export default manifestFragment({
  app: [
    // The import wizard reads this machine's scan (names only) and each tool's installed version.
    appAction('runtimes.import-scan', {
      on: 'daemon',
      label: 'Look at this machine’s Claude Code and Codex setup',
      calls: 'GET /v1/runtimes/setup/scan',
    }),
    appAction('runtimes.import-claude-version', {
      on: 'daemon',
      label: 'Read the installed Claude Code version',
      calls: 'GET /v1/claude-code/update',
    }),
    appAction('runtimes.import-codex-version', {
      on: 'daemon',
      label: 'Read the installed Codex version',
      calls: 'GET /v1/codex/update',
    }),
    // The import wizard answers the first-run steps its tools settle (`stepsSettledBy`).
    appAction('runtimes.setup-step-done', {
      on: 'daemon',
      label: 'Mark a first-run step done',
      calls: 'POST /v1/onboarding/steps/:plugin/:stepId',
    }),
  ],
});
