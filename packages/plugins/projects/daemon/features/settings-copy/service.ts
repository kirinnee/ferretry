import type { StatePort } from '@ferretry/kernel/contract';
import {
  carriedText,
  copyRefusal,
  MAX_PENDING_COPIES,
  type ProjectId,
  type SettingsCopyRequest,
  type SettingsProposal,
  SETTINGS_PROPOSALS_STATE,
  type SettingsProposalsFile,
} from '../../../contract/index.ts';

const DAMAGED = 'the held project settings file is damaged and cannot be read';
const EMPTY: SettingsProposalsFile = { format: 1, proposals: [] };

/** A refusal the route turns into an answer: a status, a stable code and a sentence that never repeats a file's text. */
interface CopyRefused {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

export type Held =
  | { readonly ok: true; readonly proposal: SettingsProposal }
  | { readonly ok: false; readonly error: CopyRefused };

/**
 * The settings another machine proposed, held for the owner. One per project: a newer proposal replaces the older one.
 * Nothing is applied here: this keeps and shows, and the owner's apply is the config-file write that already exists.
 */
export class SettingsProposals {
  constructor(
    private readonly deps: {
      readonly state: StatePort;
      readonly now: () => SettingsProposal['receivedAt'];
      readonly newRevision: () => string;
    },
  ) {}

  /** The proposal held for `project`, if any. A damaged file throws: nothing is guessed. */
  async get(project: ProjectId): Promise<SettingsProposal | undefined> {
    const read = await this.deps.state.read(SETTINGS_PROPOSALS_STATE);
    if (!read.ok) throw new Error(DAMAGED);
    return (read.value ?? EMPTY).proposals.find(held => held.project === project)?.proposal;
  }

  /**
   * Holds `request` for `project`. Every file is checked again here, whatever the sender said it checked: a file that may
   * hold a credential, or that is not readable, refuses the WHOLE proposal (a half proposal would be a different one than
   * the sender looked at), naming the collection and never a value.
   */
  async hold(project: ProjectId, request: SettingsCopyRequest): Promise<Held> {
    for (const file of request.files) {
      const why = copyRefusal(file);
      if (why !== undefined)
        return {
          ok: false,
          error: { status: 422, code: 'settings_copy_refused', message: `${file.collection}: ${why}` },
        };
    }
    const proposal: SettingsProposal = {
      from: request.from,
      receivedAt: this.deps.now(),
      revision: this.deps.newRevision(),
      files: request.files.map(file => ({ ...file, text: carriedText(file) })),
    };
    let full = false;
    const done = await this.deps.state.update(SETTINGS_PROPOSALS_STATE, current => {
      const held = current ?? EMPTY;
      const others = held.proposals.filter(entry => entry.project !== project);
      if (others.length >= MAX_PENDING_COPIES) {
        full = true;
        return held;
      }
      return { ...held, proposals: [...others, { project, proposal }] };
    });
    if (!done.ok) throw new Error(DAMAGED);
    return full
      ? {
          ok: false,
          error: {
            status: 429,
            code: 'settings_copy_full',
            message: `${String(MAX_PENDING_COPIES)} projects already have settings waiting here; apply or discard some first`,
          },
        }
      : { ok: true, proposal };
  }

  /**
   * Drops the proposal held for `project`; whether it did. With `reviewed` (the `revision` of the proposal the owner
   * looked at) it drops that revision only: a newer proposal that replaced it while the owner was reading stays held.
   */
  async clear(project: ProjectId, reviewed?: SettingsProposal['revision']): Promise<boolean> {
    let had = false;
    const done = await this.deps.state.update(SETTINGS_PROPOSALS_STATE, current => {
      const held = current ?? EMPTY;
      had = held.proposals.some(
        entry => entry.project === project && (reviewed === undefined || entry.proposal.revision === reviewed),
      );
      return had ? { ...held, proposals: held.proposals.filter(entry => entry.project !== project) } : held;
    });
    if (!done.ok) throw new Error(DAMAGED);
    return had;
  }
}
