export {
  createLinkState,
  HELD_SENDS_MAX,
  WANTED_RETRY_MS,
  type LinkState,
  type LinkStateDeps,
} from './service.ts';
export { createLinkTable, type LinkTable } from './table.ts';
export type { ApprovalRaising, AttemptSettling, HandToHost, MirrorResuming } from './ports.ts';
