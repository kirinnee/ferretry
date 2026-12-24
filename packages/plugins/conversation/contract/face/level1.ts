import { FACE_LIMITS } from './limits.ts';
import { FACE_HARNESS_WORD, FACE_STATES } from './types.ts';

/**
 * LEVEL 1, the two functions both ends call: the app before it sends a world, the frame before it believes one.
 * Pure and total: any value, any string, returns and never throws.
 */

/** Ferretry's own sessions (Warden, Learning, Pack): `warden-00002a`. Shown with upper-case hex, like everywhere else. */
const SYSTEM_CALLSIGN = /^(warden|learning|pack)-([0-9a-f]{6})$/iu;

/** `wren` → `Wren`, `mary-jane` → `Mary-Jane`: how every surface shows a callsign. */
function displayCase(name: string): string {
  return name
    .split('-')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('-');
}

/**
 * The name a face may see. A callsign from our own list (`onList`, which the app answers from the list it learned) is shown
 * in display casing; so is one of Ferretry's own (`warden-00002a`). Anything else — a name somebody typed, with a project
 * or a client in it — is `Ferret <id>`.
 */
export function publicName(id: number, name: string, onList: (name: string) => boolean): string {
  const trimmed = name.trim();
  const system = SYSTEM_CALLSIGN.exec(trimmed);
  if (system?.[1] !== undefined && system[2] !== undefined)
    return `${system[1].toLowerCase()}-${system[2].toUpperCase()}`;
  if (trimmed !== '' && onList(trimmed)) return displayCase(trimmed);
  return `Ferret ${id}`;
}

const WORLD_KEYS: ReadonlySet<string> = new Set([
  'ferrets',
  'needsYou',
  'open',
  'width',
  'height',
  'phone',
  'dark',
  'still',
]);
const FERRET_KEYS: ReadonlySet<string> = new Set(['id', 'name', 'state', 'minutes', 'harness', 'helperOf', 'asks']);
const WORLD_REQUIRED = ['ferrets', 'needsYou', 'width', 'height', 'phone', 'dark', 'still'] as const;
const FERRET_REQUIRED = ['id', 'name', 'state', 'minutes', 'harness', 'asks'] as const;

/** A whole number from 0 up to what a counter could honestly hold. */
const MAX_COUNT = 1_000_000;
/** A size in pixels: no screen is bigger. */
const MAX_PIXELS = 20_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSize = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_PIXELS;

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** A key whose value is `undefined` counts as absent (nothing of it crosses a JSON wire). */
function keysProblem(
  at: string,
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: readonly string[],
): string | undefined {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key) && value[key] !== undefined) return `${at}: "${key}" is not something a face is given`;
  }
  for (const key of required) {
    if (value[key] === undefined) return `${at}: "${key}" is missing`;
  }
  return undefined;
}

function ferretProblem(at: string, value: unknown, ids: ReadonlySet<number>): string | undefined {
  if (!isRecord(value)) return `${at}: a ferret is an object`;
  const keys = keysProblem(at, value, FERRET_KEYS, FERRET_REQUIRED);
  if (keys !== undefined) return keys;
  const { id, name, state, minutes, harness, helperOf, asks } = value;
  if (!isWhole(id, 1, MAX_COUNT)) return `${at}.id: a whole number from 1`;
  if (typeof name !== 'string' || name === '' || name.length > FACE_LIMITS.nameCharacters) {
    return `${at}.name: words, 1 to ${FACE_LIMITS.nameCharacters} characters`;
  }
  // A control character in a name is how a line break or an escape gets into somebody's drawing.
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index);
    if (code < 32 || code === 127) return `${at}.name: no control characters`;
  }
  if (typeof state !== 'string' || !(FACE_STATES as readonly string[]).includes(state)) {
    return `${at}.state: one of ${FACE_STATES.join(', ')}`;
  }
  if (!isWhole(minutes, 0, MAX_COUNT * 60)) return `${at}.minutes: a whole number from 0`;
  if (typeof harness !== 'string' || !FACE_HARNESS_WORD.test(harness)) {
    return `${at}.harness: a short lower-case word, like claude, codex or other`;
  }
  if (helperOf !== undefined && (!isWhole(helperOf, 1, MAX_COUNT) || helperOf === id || !ids.has(helperOf))) {
    return `${at}.helperOf: the id of another ferret in this world`;
  }
  if (!isWhole(asks, 0, MAX_COUNT)) return `${at}.asks: a whole number from 0`;
  return undefined;
}

/**
 * `undefined` when `value` is a world a face may be given, else what is wrong, in one line. EXACT KEYS: one key too many
 * (a `title`, a `status`, a real `sessionId`) is refused, because the whole of level 1 is that nothing a person typed
 * reaches a face. Both ends call it: the app before it sends, the frame before it believes.
 */
export function faceWorldProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return 'world: an object';
  const keys = keysProblem('world', value, WORLD_KEYS, WORLD_REQUIRED);
  if (keys !== undefined) return keys;
  const { ferrets, needsYou, open, width, height, phone, dark, still } = value;
  if (!Array.isArray(ferrets)) return 'world.ferrets: a list';
  if (ferrets.length > FACE_LIMITS.ferrets) return `world.ferrets: at most ${FACE_LIMITS.ferrets}`;
  const ids = new Set<number>();
  for (const ferret of ferrets) {
    const id = isRecord(ferret) ? ferret.id : undefined;
    if (isWhole(id, 1, MAX_COUNT)) {
      if (ids.has(id)) return `world.ferrets: id ${id} twice`;
      ids.add(id);
    }
  }
  for (const [index, ferret] of ferrets.entries()) {
    const problem = ferretProblem(`world.ferrets[${index}]`, ferret, ids);
    if (problem !== undefined) return problem;
  }
  if (!isWhole(needsYou, 0, MAX_COUNT)) return 'world.needsYou: a whole number from 0';
  if (open !== undefined && !(isWhole(open, 1, MAX_COUNT) && ids.has(open))) {
    return 'world.open: the id of a ferret in this world';
  }
  if (!isSize(width)) return 'world.width: pixels, more than 0';
  if (!isSize(height)) return 'world.height: pixels, more than 0';
  if (typeof phone !== 'boolean') return 'world.phone: true or false';
  if (typeof dark !== 'boolean') return 'world.dark: true or false';
  if (typeof still !== 'boolean') return 'world.still: true or false';
  return undefined;
}
