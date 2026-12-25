/**
 * The clean-up pass as the routes use it: who may give it, the Security log line that comes BEFORE it takes effect, and the take-back
 * that is never held up by the log (a narrowing). The rules of the pass itself are {@link CleanUpPasses}.
 *
 * Only a PERSON gives or takes back a pass: never a ferret, and not a lead for its helper. The route enforces it; this file only records.
 */
import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import { ApiError } from '@ferretry/kernel/contract';
import type {
  CleanUpPassRemoved,
  CleanUpPassRequest,
  CleanUpPassResult,
  CleanUpPassView,
} from '../../../contract/index.ts';
import { passGivenDrafts, passNotGivenDraft, passTakenBackDraft } from './audit.ts';
import type { CleanUpPasses } from './pass.ts';

export interface PassServiceDeps {
  readonly passes: CleanUpPasses;
  readonly audit: {
    readonly now: (draft: AuditDraft) => Promise<void>;
    readonly later: (draft: AuditDraft) => Promise<void>;
  };
  readonly warn: (message: string, fields?: Readonly<Record<string, string | number>>) => void;
  /** Runs `run` after `ms`: a pass that lapses says so by itself (the page re-reads), not only when somebody next asks. */
  readonly after: (ms: number, run: () => void) => void;
  readonly nowMs: () => number;
}

export class CleanUpPassService {
  readonly #deps: PassServiceDeps;

  constructor(deps: PassServiceDeps) {
    this.#deps = deps;
  }

  async view(ferret: string): Promise<CleanUpPassView> {
    return await this.#deps.passes.view(ferret);
  }

  /** Gives the pass. The line is written FIRST (`auditNow`): when it cannot be, no pass is given. */
  async give(ferret: string, request: CleanUpPassRequest, actor: AuditActor): Promise<CleanUpPassResult> {
    const { passes, audit } = this.#deps;
    let written = false;
    const result = await passes.give(ferret, request, async () => {
      // Every line is written BEFORE the pass takes effect; when one cannot be, no pass is given.
      for (const line of passGivenDrafts(actor, ferret, {
        until: request.until,
        otherFerrets: request.otherFerrets ?? false,
        named: request.named ?? [],
      })) {
        await audit.now(line).catch(() => {
          throw new ApiError(503, 'The Security log could not be written, so no pass was given.', 'audit_unavailable');
        });
        written = true;
      }
    });
    // The first line said "given, succeeded": when the pass was then NOT set (past, or changed meanwhile) the second line says so.
    if (written && result.result === 'refused')
      await audit.later(passNotGivenDraft(actor, ferret, result.why)).catch(() => undefined);
    // The checks on every use are the rule; this only makes the lapse visible at its moment.
    if (result.result === 'given')
      this.#deps.after(
        Math.max(0, Date.parse(result.pass.until) - this.#deps.nowMs()) + 1,
        () => void passes.active(ferret),
      );
    return result;
  }

  /** Takes it back. A narrowing is never held up: the line follows, and a failure to write it is only warned. */
  async takeBack(ferret: string, actor: AuditActor): Promise<CleanUpPassRemoved> {
    const { passes, audit, warn } = this.#deps;
    const result = passes.remove(ferret);
    if (result === 'taken-back')
      await audit
        .later(passTakenBackDraft(actor, ferret))
        .catch(error =>
          warn('the Security log could not take a taken-back pass', { error: String(error).slice(0, 120) }),
        );
    return { result };
  }
}
