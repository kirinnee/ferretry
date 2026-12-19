import { createHash } from 'node:crypto';
import type { AsksApiV2, RaiseInput } from '@ferretry/core-asks/contract/v2';
import { formatTaskRef } from '../../contract/index.ts';
import {
  autonomyEntry,
  specEntry,
  type AutonomyDraft,
  type SpecApprovalDraft,
  type SpecAsks,
} from '../lib/work/spec-service.ts';
import { boardKeyOf } from './asks.ts';

/** The labels of the owner's yes to a spec. A choice is read back by label, so these are the one spelling. */
export const SPEC_APPROVE = 'Approve';
export const SPEC_CHANGE = 'Change';
export const SPEC_NOT_NOW = 'Not now';
/** The labels of the once-per-topic word (core/asks reads these two exactly when it applies the owner's answer). */
export const AUTONOMY_OWN = 'Keep going on its own';
export const AUTONOMY_ASK = 'Ask me every time';

/** The same act is the same request id, so a retry is a replay and never a second ask. */
const requestIdOf = (verb: string, ...parts: readonly string[]): string =>
  `board.${verb}.${createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40)}`;

/**
 * The asks a spec raises, as daemon `choice` asks in Asks. Each is ONE ask per entry (its raise key is `board.<entry>`), so
 * raising again is the same ask: a retry, a replay and a re-write of the same spec never make a second question. The owner's
 * answer reaches the board through the `apply` it registered, which dispatches on the entry (`wiring.ts`).
 */
export class AsksSpecAsks implements SpecAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raise' | 'find' | 'close'>) {}

  async approval(draft: SpecApprovalDraft): Promise<void> {
    const ref = formatTaskRef(draft.task);
    const entry = specEntry(draft.task.id, draft.version);
    const input: RaiseInput = {
      kind: 'choice',
      title: `Approve the spec of ${draft.task.title}`.slice(0, 120),
      why: `${ref} has a spec (version ${String(draft.version)}) that needs your yes: ${draft.reasons.join('; ')}.`,
      recommendation: `${SPEC_APPROVE}: the work starts when you say yes.`,
      howToResolve: 'Answer here: Approve starts the work, Change sends it back to its lead, Not now parks it.',
      context: draft.intent === '' ? `The spec of ${ref}.` : `Intent: ${draft.intent}`,
      options: [
        { label: SPEC_APPROVE, description: 'The spec is right: start the work.' },
        { label: SPEC_CHANGE, description: 'It needs changes: the lead writes a new version.' },
        { label: SPEC_NOT_NOW, description: 'Park the task until you ask for it again.' },
      ],
      about: { kind: 'task', ref: draft.task.id },
      from: draft.ferret,
      raisedBy: 'daemon',
    };
    await this.raise(entry, input);
  }

  async autonomy(draft: AutonomyDraft): Promise<void> {
    const ref = formatTaskRef(draft.task);
    const input: RaiseInput = {
      kind: 'choice',
      title: 'How should this topic run?',
      why: `Work on this topic starts with ${ref}. Once, for the whole topic: should the ferrets keep experimenting, running specs and merging on their own, or ask you every time?`,
      recommendation: `${AUTONOMY_OWN}: you still hear about anything that is hard to undo, crosses its bound or is a new decision.`,
      howToResolve: 'Pick one; it holds for the whole topic until you change it.',
      options: [
        {
          label: AUTONOMY_OWN,
          description: 'Specs run on and the lead decides when to merge. You are asked about risky steps.',
        },
        { label: AUTONOMY_ASK, description: 'Every spec and every merge on this topic comes to you.' },
      ],
      about: { kind: 'task', ref: draft.task.id },
      from: draft.ferret,
      raisedBy: 'daemon',
    };
    await this.raise(autonomyEntry(draft.topic), input);
  }

  async withdraw(entry: string, reason: 'withdrawn' | 'superseded'): Promise<void> {
    const open = await this.asks.find({ key: boardKeyOf(entry), state: ['open'] });
    for (const ask of open.rows)
      await this.asks.close(ask.id, { reason }, { requestId: requestIdOf('spec-close', ask.id, reason) });
  }

  private async raise(entry: string, input: RaiseInput): Promise<void> {
    const key = boardKeyOf(entry);
    await this.asks.raise(input, { requestId: requestIdOf('spec', key), raiseKey: key });
  }
}
