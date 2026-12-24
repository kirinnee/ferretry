/**
 * MADE-UP FERRETS for a face's preview, its tests and the 90 runs: one source, so they all look at the same crowd. Nothing here is
 * a real ferret: the names are invented, the numbers are a pure function of a tick. 0, 3, 12 and 40 ferrets; states change every
 * few seconds; there is always one that needs the person (when there is anybody); some are helpers; one is called "Ferret 7",
 * like a ferret whose name somebody typed.
 */
import type { FaceFerret, FaceState, FaceWorld } from '../../fy-render/bounds.ts';

/** The crowd sizes the guide, the preview and the runs use. */
export const MADE_UP_COUNTS = [0, 3, 12, 40] as const;

const NAMES = [
  'Wren',
  'Otter',
  'Moss',
  'Pip',
  'Juno',
  'Sable',
  'Tansy',
  'Quill',
  'Birch',
  'Nell',
  'Fennel',
  'Rook',
  'Clove',
  'Ash',
  'Dove',
  'Thistle',
  'Maple',
  'Briar',
  'Linnet',
  'Heath',
  'Sorrel',
  'Cobb',
  'Marlow',
  'Ivy',
  'Fig',
  'Lark',
  'Rowan',
  'Dill',
  'Sedge',
  'Orla',
  'Pike',
  'Tamsin',
  'Velvet',
  'Wick',
  'Yarrow',
  'Zinnia',
  'Hazel',
  'Jasper',
  'Kestrel',
  'Larch',
] as const;

/** Seconds a state lasts before the crowd moves on. */
const SECONDS_PER_STEP = 4;

/** The index (0-based) of the made-up ferret whose name is typed, so it reads "Ferret 7". */
const TYPED_NAME_ID = 7;

const HARNESSES = ['claude', 'codex', 'other'] as const;

/** A state for ferret `index` in step `step`: mostly working, sometimes waiting or idle, now and then stopped. */
function stateAt(index: number, step: number): FaceState {
  const turn = (step + index * 5) % 10;
  if (turn < 4) return 'working';
  if (turn === 4) return 'starting';
  if (turn === 5 || turn === 6) return 'idle';
  if (turn === 7) return 'waits';
  if (turn === 8) return 'stopped';
  return 'working';
}

export interface MadeUpView {
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
  readonly dark: boolean;
  readonly still: boolean;
  /** The id of the ferret whose real chat is open, if one is. */
  readonly open?: number;
}

const LAPTOP: MadeUpView = { width: 1280, height: 800, phone: false, dark: false, still: false };
export const MADE_UP_PHONE: MadeUpView = { width: 390, height: 640, phone: true, dark: false, still: false };
export const MADE_UP_LAPTOP: MadeUpView = LAPTOP;

/**
 * The world of `count` made-up ferrets `seconds` after the start. A pure function: the same seconds give the same world. With
 * any ferret at all, exactly one needs the person in each step, and it is a different one in the next step; every fourth is
 * the helper of the one before it.
 */
export function madeUpWorld(count: number, seconds: number, view: MadeUpView = LAPTOP): FaceWorld {
  const size = Math.max(0, Math.min(Math.trunc(count), NAMES.length));
  const step = Math.floor(Math.max(0, seconds) / SECONDS_PER_STEP);
  const needs = size === 0 ? -1 : step % size;
  const ferrets: FaceFerret[] = [];
  for (let index = 0; index < size; index += 1) {
    const id = index + 1;
    const state: FaceState = index === needs ? 'needs-you' : stateAt(index, step);
    const lead = index % 4 === 3 ? ferrets[index - 1] : undefined;
    ferrets.push({
      id,
      name: id === TYPED_NAME_ID ? `Ferret ${id}` : (NAMES[index] as string),
      state,
      minutes: (step * 3 + index * 7) % 90,
      harness: HARNESSES[index % HARNESSES.length] as string,
      ...(lead === undefined ? {} : { helperOf: lead.id }),
      asks: state === 'needs-you' ? 1 + (index % 3) : 0,
    });
  }
  const needsYou = ferrets.reduce((sum, ferret) => sum + ferret.asks, 0);
  const open = view.open !== undefined && ferrets.some(ferret => ferret.id === view.open) ? view.open : undefined;
  return {
    ferrets,
    needsYou,
    ...(open === undefined ? {} : { open }),
    width: view.width,
    height: view.height,
    phone: view.phone,
    dark: view.dark,
    still: view.still,
  };
}
