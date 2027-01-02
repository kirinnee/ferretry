import type { FerretId } from '@ferretry/kernel/contract';
import type { MapFile } from '../../contract/index.ts';
import type { MapKind, MapSection, NextStep } from './line.ts';

/** What one build asks its sources with: the ferret, what it said itself, and the moment. */
export interface MapAsk {
  readonly ferret: FerretId;
  readonly own: MapFile;
  readonly nowMs: number;
}

/**
 * One owner of records, asked for what a ferret holds there. `undefined`: that part of Ferretry is off, so the map has no line of it. A source that
 * throws or is late is NAMED as missing, so it must never answer an empty list for "I could not read it".
 */
export interface MapSource {
  readonly kind: MapKind;
  read(ask: MapAsk): Promise<MapSection | undefined>;
}

/** The step a ferret set for a thing of the map, by the thing's own id. */
export const stepOf = (own: MapFile, id: string): NextStep | undefined => {
  const step = own.steps[id];
  return step === undefined ? undefined : { text: step.text, at: Date.parse(step.at) };
};
