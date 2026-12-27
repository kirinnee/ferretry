/**
 * THE FOUR SEGMENTS of an item and of a topic, in ONE place: what each is called, its sign, and its colour role. An item draws them in the
 * same order everywhere (What you wanted, Based on, Context, Where we are); a topic page draws the same four. A segment is told by its
 * NAME and its SIGN, never by colour alone: the colour (`--seg-<role>`, a role token a theme may change) is a thin edge, a faint ground and the
 * ink of the name (`ask-page.css`, measured at 4.5 : 1 in both modes).
 *
 * A part of an item (`about`, `basis`, `around`, `background`, `where`) belongs to one segment; `segmentOfPart` says which.
 */
import { CircleDot, Link2, MapPin, Target } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';

export type SegmentId = 'wanted' | 'based' | 'around' | 'where';

export interface SegmentSpec {
  readonly id: SegmentId;
  /** The words of its heading. */
  readonly name: string;
  /** What the part is called when its words are NOT the owner's wish (a merge question, a sign-in, a permission, a program's own item): "What this is about". */
  readonly otherName?: string;
  /** What stands in place of the name when the ferret did this on its own ("The ferret's own idea"), where there is such a case. */
  readonly ownIdeaName?: string;
  /** The colour role token this segment is painted with. */
  readonly token: `--seg-${SegmentId}`;
  /** The parts of an item that are this segment. */
  readonly parts: readonly string[];
  readonly Sign: ComponentType<{ readonly size?: number; readonly 'aria-hidden'?: boolean }>;
}

/** The segments in the one order every item draws them. */
export const SEGMENTS: readonly SegmentSpec[] = [
  {
    id: 'wanted',
    name: 'What you wanted',
    otherName: 'What this is about',
    ownIdeaName: 'The ferret’s own idea',
    token: '--seg-wanted',
    parts: ['about'],
    Sign: Target,
  },
  { id: 'based', name: 'Based on', token: '--seg-based', parts: ['basis'], Sign: Link2 },
  { id: 'around', name: 'Context', token: '--seg-around', parts: ['around', 'background'], Sign: CircleDot },
  { id: 'where', name: 'Where we are', token: '--seg-where', parts: ['where'], Sign: MapPin },
];

/** The segment a part of an item belongs to; none for a part that is not one (the need, the links). */
export const segmentOfPart = (part: string): SegmentSpec | undefined =>
  SEGMENTS.find(segment => segment.parts.includes(part));

/** The segment by its id. */
export const segmentById = (id: SegmentId): SegmentSpec => SEGMENTS.find(segment => segment.id === id) as SegmentSpec;

/** The sign of a segment, 15 px, hidden from a screen reader (the name beside it says it). */
export function SegmentSign({ segment }: { readonly segment: SegmentSpec }): ReactNode {
  const { Sign } = segment;
  return <Sign aria-hidden={true} size={15} />;
}
