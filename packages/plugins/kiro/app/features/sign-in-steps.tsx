/**
 * The lines of a running sign-in to Kiro and the ways to begin one: the same on the card of this computer's sign-in and on the card of an
 * own account (docs/design/button-rule.md).
 */
import { Button, type ClipboardWriter, CopyButton, SignInLine, Spinner } from '@ferretry/app/ui';
import type { ReactNode } from 'react';
import type { KiroSignInFlowView, KiroSignInView, KiroSignInWay } from '../../contract/index.ts';
import { ELSEWHERE, OTHER_ACCOUNT, pageOf, WAYS } from './sign-in-words.ts';

/** The flow as ONE card may tell it: the sign-in of another account is only "another one runs", and how that one ended is nobody's here. */
export type SeenFlow = KiroSignInFlowView | { readonly state: 'other-account' };

export const runs = (flow: SeenFlow): boolean =>
  flow.state === 'starting' ||
  flow.state === 'awaiting-approval' ||
  flow.state === 'finishing' ||
  flow.state === 'elsewhere' ||
  flow.state === 'other-account';

export const flowOf = (view: KiroSignInView, account?: string): SeenFlow =>
  view.account === account || view.flow.state === 'elsewhere'
    ? view.flow
    : runs(view.flow)
      ? { state: 'other-account' }
      : { state: 'idle' };

export const Muted = ({ children }: { readonly children: ReactNode }) => (
  <p className="m-0 text-cell leading-base text-muted">{children}</p>
);

export function SignInSteps({
  flow,
  busy,
  opened,
  onOpened,
  renew,
  cancel,
  copy,
  clock,
  beside,
}: {
  readonly flow: SeenFlow;
  readonly busy: boolean;
  readonly opened: boolean;
  readonly onOpened: () => void;
  /** A new link at the press on Open or Copy link of a sign-in that ran out. */
  readonly renew: (way: KiroSignInWay) => Promise<string | undefined>;
  readonly cancel: () => void;
  readonly copy: ClipboardWriter;
  readonly clock: () => number;
  /** Stands beside Start over. */
  readonly beside?: ReactNode;
}): ReactNode {
  return (
    <>
      {flow.state === 'starting' || flow.state === 'awaiting-approval' ? (
        <>
          <SignInLine
            tool={pageOf(flow.with)}
            words={`1 · Open ${pageOf(flow.with)}’s page, on any device.`}
            url={flow.state === 'awaiting-approval' ? flow.verificationUrl : undefined}
            expiresAt={Date.parse(String(flow.expiresAt))}
            now={clock}
            renew={async () => await renew(flow.with)}
            opened={opened}
            onOpened={onOpened}
            copy={copy}
          />
          {flow.state === 'awaiting-approval' ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-ui leading-base text-fg">
                2 · Check that {pageOf(flow.with)} shows the same code:
              </span>
              <code
                className="min-w-0 rounded-control border border-border bg-surface px-3 py-1 font-mono text-title tracking-widest text-fg"
                data-kiro-code=""
              >
                {flow.userCode}
              </code>
              <CopyButton text={flow.userCode} label="Copy the code" write={copy} />
            </div>
          ) : null}
          <p className="m-0 text-meta leading-base text-muted" role="status">
            {flow.state === 'awaiting-approval'
              ? 'Go on only if you started this sign-in yourself. Waiting for Kiro…'
              : 'Kiro is getting your link…'}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="quiet" disabled={busy} onClick={() => cancel()} data-kiro-start-over="">
              Start over
            </Button>
            {beside}
          </div>
        </>
      ) : null}
      {flow.state === 'finishing' ? (
        <p className="m-0 flex items-center gap-2 text-cell leading-base text-muted" role="status">
          <Spinner size={14} />
          Asking Kiro whether it is signed in…
        </p>
      ) : null}
      {flow.state === 'elsewhere' || flow.state === 'other-account' ? (
        <>
          <p className="m-0 text-ui leading-base text-fg">{flow.state === 'elsewhere' ? ELSEWHERE : OTHER_ACCOUNT}</p>
          <div>
            <Button type="button" variant="quiet" disabled={busy} onClick={() => cancel()} data-kiro-end="">
              End it
            </Button>
          </div>
        </>
      ) : null}
    </>
  );
}

/** Why the last one failed, and the buttons that begin one. */
export function Ways({
  flow,
  busy,
  start,
}: {
  readonly flow: SeenFlow;
  readonly busy: boolean;
  readonly start: (way: KiroSignInWay) => void;
}): ReactNode {
  return (
    <>
      {flow.state === 'failed' ? (
        <p className="m-0 text-ui leading-base text-warn" role="alert" data-kiro-failed="">
          {flow.reason}. {flow.remedy.replace(/\.$/u, '')}.
        </p>
      ) : null}
      <p className="m-0 text-ui leading-base text-fg">Sign in to Kiro with:</p>
      <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3">
        {WAYS.map(({ way, label }) => (
          <Button
            key={way}
            type="button"
            variant="secondary"
            className={way === 'builder-id' ? 'col-span-2 sm:col-span-1' : ''}
            disabled={busy}
            onClick={() => start(way)}
            data-kiro-way={way}
          >
            {label}
          </Button>
        ))}
      </div>
    </>
  );
}
