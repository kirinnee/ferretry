import { applyGlossary } from './glossary.ts';
import { type ContextTerms, repairWithTerms } from './context-terms.ts';
import { hasStopWord, isStopWordOnly, wordsOf } from '../../../contract/backchannel.ts';
import type { StreamParts } from './session.ts';

/** What a stream needs to repair a turn from the conversation: a ready snapshot of the ferret's terms (never fetched here). */
export interface ContextPart {
  /** The ferret's conversation terms, ready now; `undefined` when none is (no port, off, not read yet). */
  readonly terms?: (ferretId: string) => ContextTerms | undefined;
}

/**
 * The words of one turn put right: the product glossary, then the conversation's own rare words. With no snapshot it IS the
 * glossary, exactly. `final` is the turn's words as they are sent and also logs the per-turn NUMBERS (terms, repairs, ms),
 * never a word; `fix` is the same repair for the interim words and the echo check, silent.
 */
export class Corrector {
  constructor(
    private readonly host: {
      readonly parts: () => Pick<StreamParts, 'terms' | 'log' | 'streamId'>;
      readonly ferretId: () => string | undefined;
    },
  ) {}

  fix(text: string): string {
    return this.run(text, undefined);
  }

  final(text: string, turn: number): string {
    return this.run(text, turn);
  }

  private run(text: string, turn: number | undefined): string {
    // These words control playback. A nearby name must never turn a cut into a message.
    if (isStopWordOnly(text) || (wordsOf(text).length === 1 && hasStopWord(text))) return text;
    const parts = this.host.parts();
    const glossed = applyGlossary(text);
    const ferretId = this.host.ferretId();
    const snapshot = ferretId === undefined ? undefined : parts.terms?.(ferretId);
    if (snapshot === undefined) return glossed;
    const began = performance.now();
    const repaired = repairWithTerms(glossed, snapshot);
    if (turn !== undefined)
      parts.log.info('voice.stream.context', {
        stream: parts.streamId,
        turn,
        terms: snapshot.terms.length,
        repairs: repaired.repairs,
        ms: Math.round((performance.now() - began) * 100) / 100,
      });
    return repaired.text;
  }
}
