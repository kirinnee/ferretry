/**
 * What a login's renewal status says in words, for every surface that shows it (the Sign-ins tab and `fy login`): one
 * sentence from the two instants and one result word, relative to `now`. Pure; no token, no output, no time zone.
 */
import type { LoginRenewal } from './renewal-wire.ts';

/** "in 12 min", "3 h ago", "now": a short distance from `now`. */
function distance(at: number, now: number): string {
  const ms = at - now;
  const minutes = Math.round(Math.abs(ms) / 60_000);
  if (minutes < 1) return 'now';
  const span =
    minutes < 60
      ? `${String(minutes)} min`
      : minutes < 2 * 24 * 60
        ? `${String(Math.round(minutes / 60))} h`
        : `${String(Math.round(minutes / (24 * 60)))} days`;
  return ms > 0 ? `in ${span}` : `${span} ago`;
}

/** The one sentence a login's renewal status reads as; `undefined` when it has nothing to say. */
export function renewalWords(renewal: LoginRenewal | undefined, now: number): string | undefined {
  if (renewal === undefined) return undefined;
  const next = renewal.nextAt === undefined ? undefined : distance(Date.parse(renewal.nextAt), now);
  const last = renewal.last;
  if (last?.result === 'needs_you') return 'Needs you to sign in again before it runs out.';
  const ago = last === undefined ? undefined : distance(Date.parse(last.at), now);
  if (last?.result === 'failed')
    return `Renewal failed ${String(ago)}.${next === undefined ? '' : ` Ferretry tries again ${next}.`}`;
  if (last?.result === 'no_change')
    return `Last renewal changed nothing (${String(ago)}).${next === undefined ? '' : ` Next try ${next}.`}`;
  if (last?.result === 'renewed') return `Renewed ${String(ago)}.${next === undefined ? '' : ` Next renewal ${next}.`}`;
  return next === undefined ? undefined : `Next renewal ${next}.`;
}
