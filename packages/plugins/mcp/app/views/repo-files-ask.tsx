/**
 * The agenda ask of a repository's harness files (docs/repo-trust.md), drawn in the ask's plan slot in place of the generic
 * Approve / Reject (which would approve nothing): it reads the ferret's files NOW, shows every entry in full at once, and its one
 * button approves exactly the digest it shows, through the same route and passkey step-up as the ferret's MCP panel. Never an old
 * list: what the ask said when it was raised is only the fallback when the files cannot be read, and then nothing can be approved.
 * There is no "Don't approve" here: an ask has no close the renderer may call, so declining is the page's own control.
 */
import { useRead } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { repoFilesContextOf } from '../../contract/index.ts';
import { type McpClient, readRepoFiles } from '../lib/client.ts';
import { changeRefusalSentence, refusalCode } from '../lib/refusal.ts';
import { repoFilesApprovedWords, repoFilesApproveLabel, repoFilesNeedsYou } from '../lib/repo-files-model.ts';
import { useRepoFilesApprove } from '../lib/use-repo-files-approve.ts';
import { RepoFilesReview } from './repo-files-review.tsx';
import { PlainFailureText } from './server-row.tsx';

export interface RepoFilesAskProps {
  readonly client: McpClient;
  /** The ferret the ask is about. */
  readonly ferretId: string;
  /** The list the ask carried when it was raised (text). */
  readonly context?: string | undefined;
  readonly canControl?: boolean;
  readonly machineName?: string;
}

/** The ask's own saved list, as text: what the person can still read when the live files cannot be shown. */
const Saved = ({ context }: { readonly context: string | undefined }) =>
  context === undefined || context === '' ? null : (
    <pre className="m-0 whitespace-pre-wrap break-all font-mono text-2xs text-fg" data-repo-files-context="">
      {context}
    </pre>
  );

/**
 * What a person reads after approving while no ferret started at that moment. This ask is open, and it closes only when its
 * ferret started or stopped waiting, so a ferret still waits: the daemon starts it by itself as soon as it can.
 */
const WAITING_WORDS = 'Approved. The ferret starts by itself in a moment. If it does not, open it and press Resume.';

const Said = ({
  children,
  role = 'status',
  context,
}: {
  readonly children: string;
  readonly role?: 'status' | 'alert';
  readonly context?: string | undefined;
}) => (
  <section className="kt-panel flex min-w-0 flex-col gap-sm p-panel" data-repo-files-ask="">
    <p className="m-0 break-words text-meta text-fg" role={role}>
      {children}
    </p>
    <Saved context={context} />
  </section>
);

export function RepoFilesAskView({
  client,
  ferretId,
  context,
  canControl = true,
  machineName = 'This machine',
}: RepoFilesAskProps) {
  const {
    value: read,
    error: unread,
    refresh,
  } = useRead(call => readRepoFiles(client, ferretId, call), [client, ferretId]);
  const { writing, failure, done, approve } = useRepoFilesApprove({ client, ferretId, machineName, refresh });
  if (done !== undefined)
    return <Said>{done.resumed === 0 ? WAITING_WORDS : repoFilesApprovedWords(done.resumed)}</Said>;
  if (unread !== undefined && read === undefined) {
    if (refusalCode(unread) === 'not-found')
      return (
        <Said context={context}>
          The ferret this request was raised for is gone. Another ferret may still wait for the same files: approve them
          from that ferret’s MCP panel.
        </Said>
      );
    return (
      <section
        className="kt-panel flex min-w-0 flex-col gap-sm p-panel"
        data-repo-files-ask=""
        data-repo-files-unread=""
      >
        <p className="m-0 break-words text-meta text-warn" role="alert">
          {`The files could not be read now, so nothing can be approved here. ${changeRefusalSentence(unread)}`}
        </p>
        <Saved context={context} />
      </section>
    );
  }
  if (read === undefined) return <Said>Reading the files…</Said>;
  // This ask is still open, so a ferret still waits for it: the same approve (same digest) starts it, and changes nothing else.
  if (read.state === 'approved')
    return (
      <section className="kt-panel flex min-w-0 flex-col gap-sm p-panel" data-repo-files-ask="">
        <p className="m-0 break-words text-meta text-fg" role="status">
          These files are already approved. The ferret can start.
        </p>
        {failure === undefined ? null : <PlainFailureText failure={failure} spot="repo-files" />}
        {canControl && read.digest !== undefined ? (
          <div className="flex flex-wrap gap-xs">
            <Button
              busy={writing}
              busyLabel="Starting…"
              data-repo-files-start=""
              disabled={writing}
              onClick={() => void approve(read)}
              size="sm"
              type="button"
              variant="primary"
            >
              Start the waiting ferret
            </Button>
          </div>
        ) : null}
      </section>
    );
  if (!repoFilesNeedsYou(read)) return <Said>Nothing in this repository’s files needs approval now.</Said>;
  if (read.state === 'unreadable')
    return (
      <Said context={context} role="alert">
        {read.line ?? 'These files cannot be read.'}
      </Said>
    );
  // The ask's own list is cut when long: only an uncut one can be compared with what the files say now.
  const moved =
    context !== undefined &&
    !context.includes('… (the review shows all') &&
    context !== repoFilesContextOf(read.entries);
  return (
    <section
      className="kt-panel flex min-w-0 flex-col gap-sm p-panel"
      data-repo-files-ask=""
      data-repo-files={read.state}
    >
      {moved ? (
        <p className="m-0 text-meta text-warn" data-repo-files-moved="" role="status">
          These files changed since this request was raised. This is what they say now; approving covers exactly this
          list.
        </p>
      ) : null}
      {/* The ask's own text above this card already says what waits and why; saying it again here would read twice. */}
      <RepoFilesReview read={read} />
      {failure === undefined ? null : <PlainFailureText failure={failure} spot="repo-files" />}
      <p className="m-0 text-meta text-muted" data-repo-files-declined="">
        If you do not approve, the ferret does not start.
      </p>
      {canControl && read.digest !== undefined ? (
        <div className="flex flex-wrap gap-xs">
          <Button
            busy={writing}
            busyLabel="Approving…"
            data-repo-files-approve=""
            disabled={writing}
            onClick={() => void approve(read)}
            size="sm"
            type="button"
            variant="primary"
          >
            {repoFilesApproveLabel(read.entries)}
          </Button>
        </div>
      ) : (
        <p className="m-0 text-meta text-muted" data-repo-files-no-right="">
          This device may not approve these files.
        </p>
      )}
    </section>
  );
}
