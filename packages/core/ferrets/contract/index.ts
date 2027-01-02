/**
 * `@ferretry/core-ferrets/contract` (§2.2, §4.3, §4.4, §4.6): ferret identity and state, the harness, runner (with
 * `attach`, spine D15) and login kinds, the launch and sitrep hooks, `ferret.changed`, the Ferrets port and its files.
 * Re-exports the kernel-bound `WorkFolders` and `AgentControl` ports Ferrets provides (spine D4).
 */
export {
  commandNameOf,
  isCommandName,
  parseTerminalName,
  SPEAKS_AS_HEADER,
  TERMINAL_NAME_ENV,
  TERMINAL_OF_FERRET_CODE,
  TERMINAL_QUERY,
  type TerminalHand,
  type TerminalName,
  terminalNameOf,
} from './terminal-hand.ts';
export { typedIn } from './typed-in.ts';
export * from './automatic-message.ts';
export {
  AGENT_CONTROL_KINDS,
  type AgentControlKind,
  AgentControlPort,
  type AgentControlReader,
  type FencedPath,
  type FolderRefusal,
  type WorkFolders,
  WorkFoldersPort,
} from '@ferretry/kernel/contract';
export * from './app-hooks.ts';
export * from './bash-dialog.ts';
export * from './tool-dialog.ts';
export * from './callsign.ts';
export * from './due-ferrets.ts';
export * from './ferret-title.ts';
export * from './compaction-text.ts';
export * from './context-window.ts';
export * from './agent-address.ts';
export * from './ferret-files.ts';
export * from './file-reference.ts';
export * from './fleet-references.ts';
export * from './fleet-row.ts';
export * from './instructions-report.ts';
export * from './headline.ts';
export * from './say-nothing.ts';
export * from './history.ts';
export * from './job-keeping.ts';
export * from './hooks.ts';
export { taskAskCommand } from './task-hook.ts';
export { type HandOver, handsOver } from './hands-over.ts';
export * from './ids.ts';
export * from './ended-why.ts';
export * from './last-words.ts';
export * from './over-without-done.ts';
export * from './new-ferret-handoff.ts';
export * from './pinned-archive.ts';
export * from './pinned-program.ts';
export * from './harness-fallback.ts';
export * from './which-harness.ts';
export * from './kinds.ts';
export * from './launch-origin.ts';
export * from './live-read.ts';
export * from './file-save.ts';
export * from './file-door.ts';
export * from './media-bytes.ts';
export * from './transcript-bytes.ts';
export * from './port.ts';
export * from './records.ts';
export * from './skill-home.ts';
export * from './history-pool-home.ts';
export * from './slots.ts';
export * from './start-fingerprint.ts';
export * from './state.ts';
export { type CompactAtParse, checkCompactAt, compactAtUnused, parseCompactAt } from './view/compact-at.ts';
export * from './transfer.ts';
export * from './subtree.ts';
export * from './result.ts';
export * from './kept-tools.ts';
export * from './task-title.ts';
export * from './tree-git.ts';
export * from './tree-index.ts';
export * from './fork.ts';
export * from './move.ts';
export * from './move-effort.ts';
export * from './sessions-root.ts';
export * from './assigned-task.ts';

/**
 * The ferret view (today's session view, moved here whole): what `GET /v1/ferrets/:ferretId` describes for a reader,
 * the live line while a turn runs, how full the context is, the in-ferret search query, and the file index the search reads (its schemas, limits and matching helpers). The daemon builds them;
 * the app's chat parses the same shapes.
 */
export { type FerretContext, FerretContextSchema, type FerretView, FerretViewSchema } from './view/ferret-view.ts';
export type { OutdatedReason } from './view/ferret-view.ts';
export {
  compactionFreed,
  type FerretCompactionDone,
  type FerretCompactionRunning,
  type FerretLiveActivity,
  FerretLiveActivitySchema,
  applyDraftPiece,
  SESSION_DRAFT_MAX_CHARS,
  SESSION_DRAFT_PIECE_MAX_CHARS,
  SESSION_DRAFT_STREAM_FLAG,
  type SessionReplyDraft,
  SessionReplyDraftSchema,
} from './view/session-live.ts';
export * from './view/session-search.ts';
export { LOGIN_ENDED_CODE } from './view/session-dialog.ts';
export * from './pins.ts';
export * from './tags.ts';
export * from './session-restart.ts';
export * from './worktrees.ts';
export * from './worktree-trash.ts';
export * from './scratch-trash.ts';
export * from './worktree-move.ts';
export * from './view/event-stream.ts';
export * from './view/runtime-control.ts';
export * from './tail/index.ts';
