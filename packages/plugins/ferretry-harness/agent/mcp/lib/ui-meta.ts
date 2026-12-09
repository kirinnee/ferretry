import { z } from 'zod';
import type { AppRef } from '../../../contract/index.ts';

/** The MIME type the MCP Apps spec (2026-01-26) allows for a `ui://` resource; nothing else is stored. */
export const APP_MIME = 'text/html;profile=mcp-app';
/** The extension id a client declares in its capabilities. */
export const UI_EXTENSION = 'io.modelcontextprotocol/ui';
const MAX_URI_CHARS = 2_048;

interface ToolVisibility {
  readonly model: boolean;
  readonly app: boolean;
}
export interface ToolUi {
  readonly resourceUri?: string;
  readonly visibility: ToolVisibility;
}

const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** True for any C0 control character or DEL (written as a scan: a control character in a regex is a lint error). */
const hasControl = (text: string): boolean =>
  [...text].some(char => (char.codePointAt(0) ?? 0) < 0x20 || char === '\u007f');

const resourceUri = (value: unknown): string | undefined =>
  typeof value === 'string' && value.startsWith('ui://') && value.length <= MAX_URI_CHARS && !hasControl(value)
    ? value
    : undefined;

/**
 * Reads a tool's `_meta`. Absent `visibility` means both audiences (spec default). A `visibility` that is present but is
 * not a list of text fails CLOSED: neither audience, so a malformed tool is never offered to the model and never callable by an app.
 * Unknown audience names are ignored. The deprecated flat `_meta["ui/resourceUri"]` is read as a fallback, as the SDK does.
 */
export function toolUi(meta: unknown): ToolUi {
  const root = record(meta);
  const ui = record(root?.ui);
  const uri = resourceUri(ui?.resourceUri) ?? resourceUri(root?.['ui/resourceUri']);
  const raw = ui?.visibility;
  const visibility: ToolVisibility =
    raw === undefined
      ? { model: true, app: true }
      : Array.isArray(raw)
        ? { model: raw.includes('model'), app: raw.includes('app') }
        : { model: false, app: false };
  return uri === undefined ? { visibility } : { resourceUri: uri, visibility };
}

const MAX_DOMAINS = 64;
const MAX_DOMAIN_CHARS = 256;
/** A CSP source that could smuggle a second directive or break a header is never repaired, never dropped: the app is treated as wanting network. */
const SAFE_DOMAIN = /^[^\s;'",]+$/u;

const cspSchema = z.looseObject({ connectDomains: z.unknown().optional(), resourceDomains: z.unknown().optional() });

type Csp = NonNullable<AppRef['csp']>;

/**
 * What an app that declared something this host cannot read exactly is recorded as: "wants network". The renderer shows any app
 * with a `csp` as text (never in a frame), so a malformed or surplus declaration can only make the app refused, never strict.
 */
const WANTS_NETWORK: Csp = { connectDomains: ['*'] };

const validDomain = (item: unknown): item is string =>
  typeof item === 'string' && item.length <= MAX_DOMAIN_CHARS && SAFE_DOMAIN.test(item) && !hasControl(item);

/** The union of what the resource and the tool declared: this host never loosens. Anything unreadable, or over the runner's cap, is "wants network". */
export function appCsp(...metas: readonly unknown[]): Csp | undefined {
  const connect = new Set<string>();
  const resource = new Set<string>();
  for (const meta of metas) {
    const declared = record(record(meta)?.ui)?.csp;
    if (declared === undefined) continue;
    const parsed = cspSchema.safeParse(declared);
    if (!parsed.success) return WANTS_NETWORK;
    for (const [value, into] of [
      [parsed.data.connectDomains, connect],
      [parsed.data.resourceDomains, resource],
    ] as const) {
      if (value === undefined) continue;
      if (!Array.isArray(value) || !value.every(validDomain)) return WANTS_NETWORK;
      for (const d of value) into.add(d);
    }
  }
  if (connect.size > MAX_DOMAINS || resource.size > MAX_DOMAINS) return WANTS_NETWORK;
  if (connect.size === 0 && resource.size === 0) return undefined;
  return {
    ...(connect.size > 0 ? { connectDomains: [...connect] } : {}),
    ...(resource.size > 0 ? { resourceDomains: [...resource] } : {}),
  };
}

export function prefersBorder(meta: unknown): boolean | undefined {
  const value = record(record(meta)?.ui)?.prefersBorder;
  return typeof value === 'boolean' ? value : undefined;
}

/** `text/html;profile=mcp-app`, compared without case or spaces. */
export const isAppMime = (mime: unknown): boolean =>
  typeof mime === 'string' && mime.toLowerCase().replace(/\s+/gu, '') === APP_MIME;
