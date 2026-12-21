import {
  BROWSER_MODIFIERS,
  type BrowserModifier,
  type BrowserMouseButton,
  type BrowserTarget,
} from '../../contract/wire/target.ts';
import { browserTargetParam } from '../pages/page-acts.ts';

/** One request line the daemon wrote to the browser worker, parsed; and the two checks its parameters share. */
export type Request = {
  readonly id: number;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
};

export function parseRequest(line: string): Request {
  const value: unknown = JSON.parse(line);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('worker request must be an object');
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== 'number' || !Number.isSafeInteger(raw.id) || typeof raw.method !== 'string' || !raw.method)
    throw new Error('worker request is invalid');
  return {
    id: raw.id,
    method: raw.method,
    params:
      raw.params && typeof raw.params === 'object' && !Array.isArray(raw.params)
        ? (raw.params as Record<string, unknown>)
        : {},
  };
}

export function requiredTarget(params: Readonly<Record<string, unknown>>): BrowserTarget {
  const target = browserTargetParam(params.target);
  if (target === undefined) throw new Error('target is required');
  return target;
}

export const isButton = (value: unknown): value is BrowserMouseButton =>
  value === 'left' || value === 'right' || value === 'middle';

export const isModifier = (value: unknown): value is BrowserModifier =>
  typeof value === 'string' && (BROWSER_MODIFIERS as readonly string[]).includes(value);

export function requiredText(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`${name} is required`);
  return value;
}

export function requiredDimension(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${name} must be positive`);
  return Math.round(value);
}
