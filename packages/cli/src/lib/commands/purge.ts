/** `fy purge [--kind <kind>] [--older-than <age>] [--yes]` (CORE-20): delete what is archived. A dry run unless `--yes`. */
import {
  RetentionDueViewSchema,
  RetentionPurgeViewSchema,
  type RetentionDueView,
  type RetentionPurgeView,
} from '@ferretry/kernel/contract';
import { EXIT } from '../errors.ts';
import type { ShellContext, ShellVerb } from '../shell-context.ts';

const KERNEL = 'kernel';
/** How many ids a listing prints before it says how many more there are. */
const LISTED = 10;

const flag = (ctx: ShellContext, name: string): boolean => {
  const value = ctx.invocation.options[name];
  return value === true || value === 'true';
};

const text = (ctx: ShellContext, name: string): string | undefined => {
  const value = ctx.invocation.options[name];
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? (value[value.length - 1] as string | undefined) : undefined;
};

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;
const day = (iso: string): string => iso.slice(0, 10);
const DAY_MS = 86_400_000;
/** How long ago a due time was, as a person says it. */
export function ageText(iso: string, nowMs: number): string {
  const days = Math.floor((nowMs - Date.parse(iso)) / DAY_MS);
  if (Number.isNaN(days) || days < 1) return 'today';
  return days === 1 ? '1 day ago' : `${String(days)} days ago`;
}

/** The dry run, as a person reads it: counts first, then the oldest few, then the one command that deletes. */
function renderDue(view: RetentionDueView, command: string, nowMs: number): string {
  const lines: string[] = [];
  const total = view.kinds.reduce((sum, entry) => sum + entry.items.length, 0);
  if (total === 0) return 'Nothing is archived and old enough to delete. Nothing changed.';
  for (const entry of view.kinds) {
    if (entry.items.length === 0) continue;
    const count = `${String(entry.items.length)}${entry.more ? '+' : ''}`;
    lines.push(
      `Would delete ${count} archived ${entry.kind} item${entry.items.length === 1 && !entry.more ? '' : 's'}.`,
    );
    for (const item of entry.items.slice(0, LISTED))
      lines.push(`  ${item.id}  from ${day(item.due)} (${ageText(item.due, nowMs)})`);
    if (entry.items.length > LISTED)
      lines.push(`  … ${String(entry.items.length - LISTED)} more${entry.more ? ' (and more beyond the list)' : ''}`);
  }
  lines.push('', `Dry run: nothing was deleted. Run \`${command} --yes\` to delete these.`);
  return lines.join('\n');
}

/** What a purge did, per kind, with the plugin's own sentence for each one it left alone. */
function renderPurged(view: RetentionPurgeView, command: string): string {
  const lines: string[] = [];
  for (const entry of view.kinds) {
    const parts = [`Deleted ${String(entry.deleted)} ${entry.kind} item${entry.deleted === 1 ? '' : 's'}`];
    if (entry.skipped.length > 0) parts.push(`left ${plural(entry.skipped.length, 'item')} alone`);
    if (entry.gone > 0) parts.push(`${String(entry.gone)} already gone`);
    lines.push(`${parts.join('; ')}.`);
    for (const skipped of entry.skipped.slice(0, LISTED)) lines.push(`  ${skipped.id}: ${skipped.sentence}`);
    if (entry.skipped.length > LISTED) lines.push(`  … ${String(entry.skipped.length - LISTED)} more left alone`);
    if (entry.more) lines.push(`  More are still due: run \`${command} --yes\` again.`);
  }
  return lines.length === 0 ? 'Nothing to delete.' : lines.join('\n');
}

export const purgeVerb: ShellVerb = async ctx => {
  const { world } = ctx;
  const command = `${world.identity.binary} purge`;
  const kind = text(ctx, 'kind');
  const olderThan = text(ctx, 'older-than');
  const json = flag(ctx, 'json');
  const client = ctx.client(KERNEL);
  if (!flag(ctx, 'yes')) {
    const query: Record<string, string> = {};
    if (kind !== undefined) query.kind = kind;
    if (olderThan !== undefined) query.olderThan = olderThan;
    const view = RetentionDueViewSchema.parse(await client.call('GET /v1/retention/due', { query }));
    world.io.out(`${json ? JSON.stringify(view) : renderDue(view, command, world.host.clock.nowMs())}\n`);
    return EXIT.ok;
  }
  const body = { ...(kind === undefined ? {} : { kind }), ...(olderThan === undefined ? {} : { olderThan }) };
  const view = RetentionPurgeViewSchema.parse(await client.call('POST /v1/retention/purge', { body }));
  world.io.out(`${json ? JSON.stringify(view) : renderPurged(view, command)}\n`);
  return EXIT.ok;
};
