import type { RendererProps } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { EveningSnapshotSchema } from '../../contract/evening.ts';

const ValueSchema = z.object({ daemon: z.string().min(1), context: z.string() });

/** Agenda hands back the immutable metadata snapshot; signing in stays on the one Sign-ins screen. */
export function EveningSignInsView({ value }: RendererProps) {
  const parsed = ValueSchema.safeParse(value);
  if (!parsed.success) return null;
  let snapshot: z.infer<typeof EveningSnapshotSchema>;
  try {
    snapshot = EveningSnapshotSchema.parse(JSON.parse(parsed.data.context));
  } catch {
    return <p role="alert">This sign-in list could not be read. Open Settings › Sign-ins.</p>;
  }
  const machine = encodeURIComponent(parsed.data.daemon);
  const list = `/d/${machine}/settings/mcp/sign-ins`;
  // A tool install is not an MCP connection: the Sign-ins view lists only those, so a tool's row opens the tools' own tab.
  const tools = `/d/${machine}/settings/tools`;
  return (
    <section aria-label="Sign in before bed" className="kt-panel flex min-w-0 flex-col gap-sm p-panel">
      <p className="m-0 text-meta text-muted">Before 9 AM · {snapshot.timeZone}</p>
      <ul className="m-0 flex list-none flex-col p-0">
        {snapshot.rows.map(row => (
          <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-sm border-b border-border-soft py-xs">
            <span className="min-w-0 flex-1 basis-[12rem] break-words text-cell text-fg">
              {row.name}{' '}
              <span className="text-muted">
                {row.unreadable === true
                  ? `could not read time left${row.ends === undefined ? '' : ` · last read: ends ${row.ends}`}`
                  : `ends ${row.ends ?? ''}`}
              </span>
            </span>
            {row.kind === 'tool' ? (
              <a className="kt-btn kt-btn--sm" href={tools}>
                Open Project tools
              </a>
            ) : (
              <a className="kt-btn kt-btn--sm" href={`${list}#sign-in-${encodeURIComponent(row.id)}`}>
                Sign in
              </a>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
