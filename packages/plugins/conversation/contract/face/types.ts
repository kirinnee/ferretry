/**
 * WHAT A FACE KNOWS, LEVEL 1: no free word in it. A face is one file a ferret writes that becomes the front of the app on
 * one device (docs/fy-face.md). It gets a made-up number per ferret, a callsign from our own list (or "Ferret 3"), a state,
 * whole minutes, a kind of harness, whose helper it is and how many asks are open. NOTHING a person typed reaches it: no
 * title, no status line, no chat word, no project, no real id. Plain types only, never a schema: an exported schema is part
 * of the contract hash, and this folder is read by the frame, the app and the `fy` command alike.
 */

/** What a ferret is doing, for a face. `waits` = for another ferret; `needs-you` = for the person. */
export type FaceState = 'starting' | 'working' | 'needs-you' | 'waits' | 'idle' | 'stopped';

/** Every state, in the order a face may list them. */
export const FACE_STATES = [
  'starting',
  'working',
  'needs-you',
  'waits',
  'idle',
  'stopped',
] as const satisfies readonly FaceState[];

/**
 * The harness as a short family word the app chooses (today `claude`, `codex` or `other`). A plain string, not a closed set:
 * the harness list belongs to the harness plugins, so the seam names none of them (scripts/validate/no-closed-harness.sh).
 */
export type FaceHarness = string;
/** What a harness word may look like: lower case, short, no spaces. */
export const FACE_HARNESS_WORD = /^[a-z][a-z0-9-]{0,31}$/u;

export interface FaceFerret {
  /** 1, 2, 3 ... made up for this face, never the real id. */
  readonly id: number;
  /** "Wren", or "Ferret 3" when somebody typed the name. */
  readonly name: string;
  readonly state: FaceState;
  /** Whole minutes in this state. */
  readonly minutes: number;
  readonly harness: FaceHarness;
  /** The `id` of its lead, when it is a helper. */
  readonly helperOf?: number;
  /** Open asks, only how many. */
  readonly asks: number;
}

export interface FaceWorld {
  readonly ferrets: readonly FaceFerret[];
  /** Everything that waits for the person, also what no ferret owns. */
  readonly needsYou: number;
  /** The `id` of the ferret whose real chat is open. */
  readonly open?: number;
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
  readonly dark: boolean;
  /** "Reduce motion". */
  readonly still: boolean;
}

// What a face can do (what travels between its four sides is the frame's own: `app/src/face/frame/port.ts`) ─────────

/** The keys a face hears, and only while it has the focus. Never a letter or a number. */
export const FACE_KEYS = ['up', 'down', 'left', 'right', 'space', 'enter'] as const;
export type FaceKey = (typeof FACE_KEYS)[number];

/** Where `go` may lead: our own pages, nothing else. No message carries a word for a ferret, an approval or a setting. */
export const FACE_PLACES = ['home', 'agenda', 'board'] as const;
export type FacePlace = (typeof FACE_PLACES)[number];

/** A real part of ours the app lays over a hole (`<fy-part name="chat" ferret="3">`): the slots `face.chat` and `face.feed`. */
export const FACE_PART_NAMES = ['chat', 'feed'] as const;
export type FacePartName = (typeof FACE_PART_NAMES)[number];

/**
 * Why a face is over. The words a person reads are the app's.
 *
 *   failed  its code did not start, or its first drawing never stood
 *   silent  it said nothing for `FACE_LIMITS.silentMs`: a loop without end
 *   flood   it sent more messages than a face could need
 *   slow    the app itself stood still again and again while it was on the screen
 *   left    its frame went to another page
 *   closed  its frame died, or never came
 */
export type FaceEnd = 'failed' | 'silent' | 'flood' | 'slow' | 'left' | 'closed';

/** Something wrong in a face, to SHOW a person: its own words (or the drawer's), and the line of its file where there is one. */
export interface FaceProblem {
  readonly words: string;
  readonly line?: number;
}

/** A hole the drawer measured, in pixels of the frame. `ferret` is the face's made-up number. */
export interface FacePart {
  readonly name: FacePartName;
  readonly ferret: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
