/**
 * WHAT THE FRAME OF AN INTERACTIVE PART MAY SAY TO THE PAGE. The author's code shares that frame's realm, so it can forge every word of it: only these
 * are read, each with exactly its own keys and a bounded value, and none of them can do more than give the frame a height or end it.
 */
import { FY_RENDER_SANDBOX_LIMITS } from '@ferretry/app/fy-render';

type FrameMessage =
  | { readonly kind: 'shell-ready' }
  | { readonly kind: 'rendered' }
  | { readonly kind: 'beat' }
  | { readonly kind: 'height'; readonly height: number }
  | { readonly kind: 'error'; readonly message: string };

const MAX_SIDE = 16_384;

const side = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_SIDE;

const keyed = (message: Record<string, unknown>, ...keys: readonly string[]): boolean =>
  Object.keys(message).length === keys.length && keys.every(key => Object.hasOwn(message, key));

/** One message of the frame, or `null` for anything else. */
export function readFrameMessage(value: unknown): FrameMessage | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const message = value as Record<string, unknown>;
  const { kind, width, height, message: text } = message;
  if (kind === 'shell-ready' || kind === 'beat') return keyed(message, 'kind') ? { kind } : null;
  if (kind === 'rendered')
    return keyed(message, 'kind', 'width', 'height') && side(width) && side(height) ? { kind } : null;
  if (kind === 'height') return keyed(message, 'kind', 'height') && side(height) ? { kind, height } : null;
  if (kind !== 'error' || !keyed(message, 'kind', 'message', 'class')) return null;
  return typeof text === 'string' && [...text].length <= FY_RENDER_SANDBOX_LIMITS.messageCharacters
    ? { kind, message: text }
    : null;
}
