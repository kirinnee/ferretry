/**
 * Settings › Sign-ins as words: one row per sign-in, what it says about itself, and which of its two buttons works.
 * Pure. The daemon owns the facts (`GET /v1/mcp/auth`); this module owns the prose, so a row reads the same however
 * it is drawn.
 *
 * A row is GENERIC over what signs in (`kind`): MCP servers today, tool installs when they join the list. Nothing here
 * is MCP-shaped beyond where a row's name comes from.
 */

import { type McpOAuthConnection, type McpOAuthOrigin, parseMcpProjectSubject } from '../../contract/index.ts';
import { type McpSignInTone, RENEW_FAILED } from './sign-in-model.ts';
import { timeUntil } from './time.ts';

type SignInKind = 'mcp' | 'tool';

/** What the Refresh button can do right now: press it, or why not. */
type RefreshOffer = { readonly can: true } | { readonly can: false; readonly reason: string };

export interface SignInRow {
  readonly kind: SignInKind;
  /** What the daemon's routes take: a component's name, or a project server's subject. */
  readonly id: string;
  /** What a person calls it. */
  readonly name: string;
  /** "global", "personal" or "repo: infra". */
  readonly origin: string;
  /** The state in two or three words, drawn as a badge: "Signed in", "Needs sign-in", "Expired", "Renew failed". */
  readonly status: string;
  /** The one line after it, when there is one: "renews in 41 min", "expires 2:10 AM", "refused". */
  readonly detail?: string;
  readonly tone: McpSignInTone;
  readonly refresh: RefreshOffer;
  readonly signIn: 'Sign in' | 'Sign in again';
}

/** The origin as one line: the three kinds, with the repo's name after the colon. */
export const originLabel = (origin: McpOAuthOrigin): string =>
  origin.kind === 'repo' ? (origin.name === undefined ? 'repo' : `repo: ${origin.name}`) : origin.kind;

/** "41 min", "3 h", "2 d" — how long until an instant, or `now` once it has passed. */
export function renewsIn(expiresAt: string, nowMs: number): string {
  const left = timeUntil(expiresAt, nowMs);
  if (left === null || left === 'now') return 'now';
  const unit = left.slice(-1);
  const amount = left.slice(0, -1);
  return unit === 'm' ? `${amount} min` : `${amount} ${unit}`;
}

/** "2:10 AM" in the person's own clock, with the day once it is not today. */
export function clockTime(iso: string, nowMs: number): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === new Date(nowMs).toDateString()
    ? time
    : `${at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`;
}

interface RowState {
  readonly status: string;
  readonly detail?: string;
  readonly tone: McpSignInTone;
}

const stateOf = (connection: McpOAuthConnection, nowMs: number): RowState => {
  if (connection.lastRenewError !== undefined)
    return { status: RENEW_FAILED, detail: connection.lastRenewError, tone: 'warn' };
  if (connection.state === 'needs-sign-in') return { status: 'Needs sign-in', tone: 'warn' };
  if (connection.state === 'expired')
    return connection.renewable
      ? { status: 'Expired', detail: 'renews at next launch', tone: 'pend' }
      : {
          status: 'Expired',
          ...(connection.expiresAt === undefined ? {} : { detail: clockTime(connection.expiresAt, nowMs) }),
          tone: 'warn',
        };
  if (connection.expiresAt === undefined) return { status: 'Signed in', tone: 'ok' };
  return connection.renewable
    ? { status: 'Signed in', detail: `renews in ${renewsIn(connection.expiresAt, nowMs)}`, tone: 'ok' }
    : { status: 'Signed in', detail: `expires ${clockTime(connection.expiresAt, nowMs)}`, tone: 'ok' };
};

const refreshOf = (connection: McpOAuthConnection): RefreshOffer => {
  if (connection.renewable) return { can: true };
  return {
    can: false,
    reason:
      connection.state === 'needs-sign-in'
        ? 'Sign in first: there is nothing to renew.'
        : 'This server gave no way to renew, so only signing in again helps.',
  };
};

/** One sign-in as a row. A project server's name is the part before its project key. */
export const signInRow = (connection: McpOAuthConnection, nowMs: number): SignInRow => {
  const state = stateOf(connection, nowMs);
  return {
    kind: 'mcp',
    id: connection.component,
    name: parseMcpProjectSubject(connection.component)?.name ?? connection.component,
    origin: originLabel(connection.origin),
    status: state.status,
    ...(state.detail === undefined ? {} : { detail: state.detail }),
    tone: state.tone,
    refresh: refreshOf(connection),
    signIn: connection.state === 'needs-sign-in' && connection.signedInAt === undefined ? 'Sign in' : 'Sign in again',
  };
};

/** Every row, needing-you first (yellow rows on top), then by name. */
export const signInRows = (connections: readonly McpOAuthConnection[], nowMs: number): readonly SignInRow[] =>
  connections
    .map(connection => signInRow(connection, nowMs))
    .sort(
      (left, right) =>
        Number(right.tone === 'warn') - Number(left.tone === 'warn') ||
        left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }),
    );
