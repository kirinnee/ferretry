import { type FeedView, FeedViewSchema } from '../../contract/index.ts';

export const parseView = (raw: unknown): FeedView => FeedViewSchema.parse(raw);

/** The human lines for a view: the one-sentence status, then what the last read did. */
export function viewLines(view: FeedView): string[] {
  const { status } = view;
  const lines = [status.sentence];
  if (status.sequence !== undefined) lines.push(`sequence  ${String(status.sequence)}`);
  if (status.expires !== undefined) lines.push(`expires   ${status.expires}`);
  const providers = Object.entries(view.models);
  if (providers.length > 0)
    lines.push(`providers ${providers.map(([name, ids]) => `${name} (${String(ids.length)})`).join(', ')}`);
  if (status.last !== undefined) lines.push(`last read ${status.last.at}: ${status.last.sentence}`);
  return lines;
}
