import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TranslatorOutput } from '@ferretry/core-ferrets/contract';
import { InstantSchema, type Instant } from '@ferretry/std';
import { AgyEventSchema, type AgyEvent } from '../../../tail/lib/events.ts';
import { freshFrames, foldFrame, type Folded, type Frame, type FrameState } from '../../../tail/lib/frames.ts';
import { createAntigravityTranslator } from '../../../tail/lib/translator.ts';

const FIXTURES = join(import.meta.dir, '../../fixtures/tail/agy-1.5.32');

export const RUN = 'run-1';

export const AT = InstantSchema.parse('2026-12-20T09:00:00.000Z');

export const translator = createAntigravityTranslator();

/** The frames of a recorded turn (`dir` says who sent a line), each stamped one second after the one before. */
export function fixtureFrames(name: string): readonly Frame[] {
  return readFileSync(join(FIXTURES, `${name}.jsonl`), 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .map((line, index) => {
      const { dir, message } = JSON.parse(line) as Pick<Frame, 'dir' | 'message'>;
      return { dir, message, at: InstantSchema.parse(new Date(Date.parse(AT) + index * 1000).toISOString()) };
    });
}

/** Folds frames one by one, as a follower would, keeping the state between them. */
export function foldAll(frames: readonly Frame[], from: FrameState = freshFrames(RUN)): Folded {
  let state = from;
  const events: AgyEvent[] = [];
  for (const frame of frames) {
    const folded = foldFrame(state, frame);
    state = folded.state;
    events.push(...folded.events);
  }
  return { state, events };
}

export const eventsOf = (name: string): readonly AgyEvent[] => foldAll(fixtureFrames(name)).events;

/** Every event must be one the translator's own schema accepts: the fold and the schema agree. */
export const checked = (events: readonly AgyEvent[]): readonly AgyEvent[] => events.map(e => AgyEventSchema.parse(e));

export const protocol = (events: readonly AgyEvent[], cursor?: string): TranslatorOutput =>
  translator.translate({ input: { source: 'protocol', events }, cursor });

export const look = (text: string, cursor?: string, at: Instant = AT): TranslatorOutput =>
  translator.translate({ input: { source: 'pane', look: text, at }, cursor });
