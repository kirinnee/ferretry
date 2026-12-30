/**
 * The import kit: what other plugins' first-run pages build on (the install pages of Claude Code and Codex, the AI picker, the
 * permissions page), and what the first run's "Bring your setup over?" page and the Settings import wizard are drawn from.
 * Public through `@ferretry/plugin-runtimes/import-kit`.
 *
 * - `useScan(client, { run })`: the shared scan of the machine, read once per run; `readSetupScanAhead` starts it when the flow
 *   opens, `forgetSetupScanAhead` drops it when the flow closes, `useScanAhead` looks at it without asking again.
 * - `StepBody`, `StepActions`, `StepCommand`, `StepLine`, `InstalledDemo`: the frame around a first-run page's words.
 */
export type { ToolModel } from './model.ts';
export {
  forgetSetupScanAhead,
  lookAtScanAhead,
  readSetupScanAhead,
  useScan,
  useScanAhead,
} from './use-harness-scan.ts';
export { InstalledDemo, StepActions, StepBody, StepCommand, StepLine } from './step-parts.tsx';
export { InstallFailure, installFailureSentence } from './install-failure.ts';
export { InstallProgressList } from './install-progress.tsx';
export {
  type Answer,
  blind,
  cards,
  type Event,
  foreign,
  initial,
  nextAction,
  noteOf,
  ownNote,
  running,
  step,
  type Watch,
} from './install-watch.ts';
