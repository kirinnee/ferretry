/**
 * Codex's own sign-in, on screen. Nothing here is shared with Claude, and that is the design.
 *
 * ## A DEVICE CODE HAS NO FIELD; A LINK HAS ONE, FOR AN ADDRESS
 *
 * Codex's default is a real device grant: the person opens a link, types a one-time code AT THE
 * PROVIDER, and the harness child — which is polling — finishes on its own. There is nothing for a person
 * to bring back, so the device screens have no field at all.
 *
 * An account or workspace can turn device codes off. Then Codex's ordinary browser login is the way in:
 * the provider sends the browser to a `localhost` address on the machine, which a phone cannot load,
 * and the person pastes THAT ADDRESS here. It is the one field this panel has, it appears only in
 * `awaiting-callback`, and it is cleared before the request settles, like Claude's code. The daemon
 * moves to it by itself when Codex says device codes are unavailable; "Sign in with a link instead"
 * moves to it by choice.
 *
 * That is why this is a separate component rather than a flag on Claude's: what comes back, and from
 * where, is different for each harness.
 *
 * ## BOTH VALUES OR NEITHER
 *
 * A device grant needs the link AND the code: a link with no code sends somebody to a page that asks for
 * one, and a code with no link is a string nobody can spend. The daemon publishes them together or not at
 * all, so this panel never renders half a grant.
 *
 * ## THE CODE IS NOT A SECRET, AND THE WARNING IS THE PROVIDER'S OWN
 *
 * Completing this binds whichever account the person signs in as — the risk is **account substitution**,
 * not disclosure. `codex login --device-auth` prints its own warning about a code somebody else gave you,
 * and the same caution is worth repeating here rather than a vaguer one about theft.
 */

import type { CodexLoginFlow, HarnessLoginLastCode } from '../../contract/index.ts';
import { Check, CheckCircle2, Copy, KeyRound, Link2, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cn, lateWords, SentValue, SignInCode, takenWords } from '../ui.ts';
import { ActionRow, Button } from '../ui.ts';
import { browserClipboardWriter, type ClipboardWriter, CopyButton } from '../ui.ts';
import { SignInDemo } from './sign-in-demo.tsx';
import { type LinkLife, LinkLine, NO_LIFE, ResumedNote, WayOut } from './sign-in-restart.tsx';
import type { LoginPanelWording } from '../lib/harness-login-model.ts';

export interface CodexLoginPanelProps {
  readonly accountLabel: string;
  /** The login's id, which keeps this panel's element ids unique on a page with several. */
  readonly loginId: string;
  readonly flow: CodexLoginFlow | null;
  readonly busy: boolean;
  readonly refusal: string | null;
  readonly onStart: () => void;
  readonly onCancel: () => void;
  /** End this sign-in and start a fresh one. Offered while one is running; absent where nothing can. */
  readonly onStartOver?: () => void;
  /**
   * Look in the login's store again, launching nothing. Offered only on a sign-in whose harness
   * finished but whose login was not found (`recheck`): it may have landed late.
   */
  readonly onRecheck?: () => void;
  /** Set when the tool itself is not on the machine: how it gets there. A new sign-in is then "Look again". */
  readonly install?: ReactNode;
  /** Move a device code that did not work to the link sign-in, in the same flow. */
  readonly onUseLink: () => void;
  /** Start a fresh sign-in with a link, after a device code failed. */
  readonly onStartLink: () => void;
  /** Start a fresh sign-in with a device code, after a link failed: the way back from the link-first default. */
  readonly onStartDeviceCode: () => void;
  /** Hand the address the browser ended on to Codex on the machine. Write-only. */
  readonly onSubmitAddress: (address: string) => Promise<unknown>;
  /** What the shared line needs to open, copy and renew the link. */
  readonly life?: LinkLife;
  /** In the setup: Back is the way out, so there is no Cancel. */
  readonly setup?: boolean;
  /** In the setup: one more quiet button for the row under the field (the page's "Use a key instead"). */
  readonly extra?: ReactNode;
  /** This sign-in used the link (so an ending speaks about the link, never about a code). */
  readonly linked: boolean;
  readonly copy?: ClipboardWriter;
  /** What one sign-in covers, and what to say once it is done. */
  readonly wording: LoginPanelWording;
  /**
   * The small form, for a card that already says whose sign-in this is (a chat's): no heading of its own on screen, what the
   * sign-in covers comes last, and on a narrow card no picture between the link and the paste field.
   */
  readonly compact?: boolean;
  className?: string;
}

/**
 * What to say when a sign-in ended because of its code or its address. An expired device code is said as
 * "expired", never "rejected": nobody sent a code Codex could refuse.
 */
const codexEnding = (
  lastCode: HarnessLoginLastCode | undefined,
  linked: boolean,
): { readonly sentence: string; readonly next: string; readonly action: string } | null => {
  if (lastCode === 'expired' && linked) {
    return {
      sentence: 'That sign-in link expired before its address came back.',
      next: 'Get a new link, sign in, then paste the address it leads to.',
      action: 'Get a new link',
    };
  }
  if (lastCode === 'expired') {
    return {
      sentence: 'That one-time code expired before it was approved.',
      next: 'Get a new code, then enter it on the provider’s page.',
      action: 'Get a new code',
    };
  }
  if (lastCode === 'rejected') {
    return {
      sentence: 'Codex couldn’t finish signing in with that address.',
      next: 'Try again, and paste the address from that newest attempt.',
      action: 'Try again',
    };
  }
  return null;
};

/** The device code's own button, with its word: [Copy code] (a tick and "Copied" after the press). */
function CopyCode({ code, write }: { readonly code: string; readonly write: ClipboardWriter }) {
  const [state, setState] = useState<'idle' | 'copied' | 'refused'>('idle');
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        icon={state === 'copied' ? <Check size={16} /> : <Copy size={16} />}
        aria-label="Copy the Codex device code"
        data-onboarding-copy="Copy the Codex device code"
        onClick={() =>
          void write(code).then(
            () => setState('copied'),
            () => setState('refused'),
          )
        }
      >
        {state === 'copied' ? 'Copied' : 'Copy code'}
      </Button>
      {state === 'refused' ? (
        <span className="text-meta leading-base text-warn" role="status" data-codex-login-copy-refused="">
          Copy was blocked, select the text instead.
        </span>
      ) : null}
    </>
  );
}

/** "Why" is one of the quiet buttons of the way-out row (same height, same gap as Start over and Use a key instead); its words open under the row. */
function DeviceWhy({
  busy,
  onUseLink,
  onStartOver,
  extra,
}: {
  readonly busy: boolean;
  readonly onUseLink: () => void;
  readonly onStartOver: (() => void) | undefined;
  readonly extra: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <WayOut
        busy={busy}
        onStartOver={onStartOver}
        onCancel={undefined}
        extra={extra}
        lead={
          <Button
            type="button"
            variant="quiet"
            aria-expanded={open}
            onClick={() => setOpen(value => !value)}
            data-sign-in-why-toggle=""
          >
            Why
          </Button>
        }
      />
      <div hidden={!open} className="text-meta leading-base text-muted" data-sign-in-why="">
        <p className="m-0">
          ChatGPT finishes on its own, so there is nothing to paste back. If a website or another person gave you a
          code, stop.
        </p>
        <p className="m-0 mt-1" data-codex-login-use-link="">
          Device code didn’t work?{' '}
          <button type="button" className="fy-inline-action" onClick={onUseLink} disabled={busy}>
            Sign in with a link instead
          </button>
        </p>
      </div>
    </>
  );
}

export function CodexLoginPanel({
  accountLabel,
  loginId,
  flow,
  busy,
  refusal,
  onStart,
  onCancel,
  onStartOver,
  onRecheck,
  install,
  onUseLink,
  onStartLink,
  onStartDeviceCode,
  onSubmitAddress,
  linked,
  copy = browserClipboardWriter(),
  wording,
  compact = false,
  life = NO_LIFE,
  setup = false,
  extra,
  className,
}: CodexLoginPanelProps) {
  const ending = flow?.state === 'failed' ? codexEnding(flow.lastCode, linked) : null;
  const state = flow?.state ?? 'idle';
  return (
    <section
      aria-labelledby={`codex-login-${loginId}`}
      data-codex-login={state}
      data-codex-login-identity={loginId}
      className={cn(compact ? 'min-w-0' : 'kt-panel overflow-hidden', className)}
    >
      <header className={compact ? 'sr-only' : 'border-b border-border bg-surface-2 px-panel py-3'}>
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-control border border-border bg-surface text-fg">
            <KeyRound size={20} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="m-0 text-meta font-semibold text-muted">Codex sign-in</p>
            <h3 id={`codex-login-${loginId}`} className="m-0 mt-0.5 text-title font-semibold text-fg">
              {accountLabel}
            </h3>
          </div>
        </div>
      </header>

      <div className={compact ? 'space-y-3' : 'space-y-4 p-panel'}>
        {compact ? null : (
          <div className="flex items-start gap-2 rounded-panel border border-border bg-surface-2 px-panel py-2 text-ui leading-base text-muted">
            <ShieldCheck size={17} className="mt-0.5 shrink-0 text-ok" aria-hidden="true" />
            <p className="m-0">{wording.coverage}</p>
          </div>
        )}

        {refusal === null ? null : (
          <p
            role="alert"
            className="m-0 flex items-start gap-2 rounded-panel border border-warn-border bg-warn-bg px-panel py-2 text-ui leading-base text-warn"
          >
            <TriangleAlert size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
            {refusal}
          </p>
        )}

        <ResumedNote flow={flow} />

        {state === 'idle' ? (
          <div className="space-y-3">
            <p className="m-0 text-ui leading-base text-muted">
              {linked
                ? 'Open the link, sign in, then paste back the address the browser ends on.'
                : 'Open the link and type the code at the provider’s page. Nothing comes back here.'}
            </p>
            <ActionRow
              primary={
                <Button type="button" variant="primary" onClick={onStart} disabled={busy}>
                  <Link2 size={16} aria-hidden="true" />
                  Sign in to Codex
                </Button>
              }
            />
          </div>
        ) : null}

        {state === 'starting' ? (
          <div className="space-y-3">
            <LinkLine tool="ChatGPT" words="1 · Open this link anywhere" url={undefined} life={life} copy={copy} />
            <WayOut busy={busy} onStartOver={onStartOver} onCancel={setup ? undefined : onCancel} extra={extra} />
          </div>
        ) : null}

        {setup && flow?.state === 'awaiting-approval' ? (
          <div className="space-y-2" data-codex-login-device="">
            <LinkLine
              tool="ChatGPT"
              words="1 · Open this link anywhere."
              url={flow.verificationUrl}
              life={life}
              copy={copy}
            />
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" data-codex-login-code-line="">
              <span className="text-ui leading-base text-fg">2 · Type this code there:</span>
              <code
                data-codex-login-user-code=""
                className="min-w-0 rounded-control border border-border bg-surface px-3 py-1 font-mono text-title tracking-widest text-fg"
              >
                {flow.userCode}
              </code>
              <CopyCode key={flow.userCode} code={flow.userCode} write={copy} />
            </div>
            <p className="m-0 text-meta leading-base text-muted" role="status">
              Only if you started this sign-in yourself. Waiting for ChatGPT…
            </p>
            <DeviceWhy busy={busy} onUseLink={onUseLink} onStartOver={onStartOver} extra={extra} />
          </div>
        ) : null}

        {setup && flow?.state === 'awaiting-callback' ? (
          <div className="space-y-3" data-codex-login-callback="">
            {flow.deviceCode === 'unavailable' ? (
              <p data-codex-login-device-unavailable="" className="m-0 text-ui leading-base text-muted">
                This account doesn’t allow device codes, so ChatGPT will sign in with a link instead.
              </p>
            ) : null}
            <LinkLine
              tool="ChatGPT"
              words="1 · Open ChatGPT and sign in."
              url={flow.verificationUrl}
              life={life}
              copy={copy}
            />
            <SignInCode
              key={flow.flowId}
              id={`codex-login-address-${loginId}`}
              label="2 · The page it ends on does not load. Copy its address and paste it here."
              placeholder="http://localhost:1455/auth/callback?code=…"
              kind="address"
              link={flow.verificationUrl}
              send={onSubmitAddress}
              asks="ChatGPT"
              disabled={busy}
              problem={refusal ?? undefined}
            />
            <WayOut busy={busy} onStartOver={onStartOver} onCancel={undefined} extra={extra} />
          </div>
        ) : null}

        {!setup && flow?.state === 'awaiting-approval' ? (
          <div className="space-y-4">
            <div className={setup ? 'min-w-0' : 'rounded-panel border border-accent/40 bg-accent-soft p-panel'}>
              <LinkLine
                tool="ChatGPT"
                words="1 · Open this link anywhere"
                url={flow.verificationUrl}
                life={life}
                copy={copy}
              />
            </div>
            <div className="rounded-panel border border-border bg-surface-2 p-panel">
              <p className="m-0 text-meta font-semibold text-muted">2 · Type this code there</p>
              <div className="mt-2 flex min-w-0 items-center gap-2">
                <code
                  data-codex-login-user-code=""
                  className="min-w-0 flex-1 rounded-control border border-border bg-surface px-3 py-2 font-mono text-title tracking-widest text-fg"
                >
                  {flow.userCode}
                </code>
                <CopyButton text={flow.userCode} label="Copy the Codex device code" write={copy} />
              </div>
              <p className="m-0 mt-2 text-meta leading-base text-muted">
                Continue only because you started this sign-in here. If a website or another person gave you a code,
                stop.
              </p>
            </div>
            <p className="m-0 text-ui leading-base text-muted" role="status">
              Waiting for the provider. Codex finishes on its own — there is nothing to paste back.
            </p>
            <WayOut busy={busy} onStartOver={onStartOver} onCancel={setup ? undefined : onCancel} extra={extra} />
            <div className="border-t border-border pt-3" data-codex-login-use-link="">
              <p className="m-0 text-meta leading-base text-muted">Device code didn’t work?</p>
              <div className="mt-2">
                <ActionRow
                  secondary={
                    <Button type="button" onClick={onUseLink} disabled={busy}>
                      Sign in with a link instead
                    </Button>
                  }
                />
              </div>
            </div>
          </div>
        ) : null}

        {!setup && flow?.state === 'awaiting-callback' ? (
          <div className="fy-sd-host" data-codex-login-callback="">
            <div className="fy-sd-layout" data-compact={compact ? '' : undefined}>
              <div className="fy-sd-steps space-y-4" data-sign-in-steps="">
                {flow.deviceCode === 'unavailable' ? (
                  <p
                    data-codex-login-device-unavailable=""
                    className="m-0 flex items-start gap-2 rounded-panel border border-border bg-surface-2 px-panel py-2 text-ui leading-base text-fg"
                  >
                    <TriangleAlert size={17} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
                    This account doesn’t allow device codes, so Codex will sign in with a link instead.
                  </p>
                ) : null}
                <div className={setup ? 'min-w-0' : 'rounded-panel border border-accent/40 bg-accent-soft p-panel'}>
                  <LinkLine
                    tool="ChatGPT"
                    words="1 · Open this link and sign in"
                    url={flow.verificationUrl}
                    life={life}
                    copy={copy}
                  />
                </div>
                <div className="rounded-panel border border-border bg-surface-2 p-panel">
                  <p className="m-0 text-meta font-semibold text-fg">
                    2 · Copy the address of the page that won’t load
                  </p>
                  <p className="m-0 mt-2 text-ui leading-base text-muted">
                    It starts with <code className="font-mono text-meta">http://localhost</code> — that’s expected.
                  </p>
                </div>
              </div>
              {setup ? null : <SignInDemo kind="address" />}
              <div className="fy-sd-form space-y-2">
                <SignInCode
                  key={flow.flowId}
                  id={`codex-login-address-${loginId}`}
                  label="3 · Paste that address here"
                  placeholder="http://localhost:1455/auth/callback?code=…"
                  kind="address"
                  link={flow.verificationUrl}
                  send={onSubmitAddress}
                  asks="ChatGPT"
                  disabled={busy}
                  problem={refusal ?? undefined}
                >
                  {setup ? null : (
                    <p className="m-0 mt-2 text-meta leading-base text-faint">
                      Goes straight to Codex on this machine. Kept nowhere, never shown back.
                    </p>
                  )}
                </SignInCode>
                <WayOut busy={busy} onStartOver={onStartOver} onCancel={setup ? undefined : onCancel} extra={extra} />
              </div>
            </div>
          </div>
        ) : null}

        {flow?.state === 'finishing' ? (
          <div className="flex flex-col gap-3">
            <SentValue label="The address you pasted" words={takenWords('ChatGPT')} late={lateWords('ChatGPT')} />
            <WayOut busy={busy} onStartOver={onStartOver} onCancel={setup ? undefined : onCancel} extra={extra} />
          </div>
        ) : null}

        {flow?.state === 'complete' ? (
          <div
            className="flex items-start gap-3 rounded-panel border border-ok/40 bg-ok-bg p-panel text-ui leading-base text-fg"
            role="status"
          >
            <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-ok" aria-hidden="true" />
            <div className="min-w-0">
              <p className="m-0 font-semibold">{wording.signedIn}</p>
            </div>
          </div>
        ) : null}

        {flow?.state === 'failed' ? (
          <div
            role="alert"
            className="space-y-2 rounded-panel border border-warn-border bg-warn-bg px-panel py-2 text-ui leading-base text-warn"
          >
            {/* An ending about the code or the address needs a fresh attempt, not the host command every
                other failure names. */}
            <p className="m-0 flex items-start gap-2">
              <TriangleAlert size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
              {ending?.sentence ?? flow.reason}
            </p>
            <p className="m-0 text-meta leading-base">{ending?.next ?? flow.remedy}</p>
            {install}
            <div className="fy-action-stack">
              {onRecheck === undefined ? null : (
                <Button type="button" variant="primary" onClick={onRecheck} disabled={busy} data-sign-in-recheck="">
                  <RefreshCw size={16} aria-hidden="true" />
                  {busy ? 'Looking…' : 'Look for the login again'}
                </Button>
              )}
              <Button type="button" variant="outline" onClick={onStart} disabled={busy}>
                {install === undefined ? (
                  <Link2 size={16} aria-hidden="true" />
                ) : (
                  <RefreshCw size={16} aria-hidden="true" />
                )}
                {install === undefined ? (ending?.action ?? 'Start a new sign-in') : 'Look again'}
              </Button>
              {install !== undefined ? null : linked ? (
                <Button type="button" onClick={onStartDeviceCode} disabled={busy} data-codex-login-use-device-code="">
                  Use a device code instead
                </Button>
              ) : (
                <Button type="button" onClick={onStartLink} disabled={busy}>
                  Sign in with a link instead
                </Button>
              )}
            </div>
          </div>
        ) : null}

        {compact && !setup && state !== 'complete' ? (
          <p className="m-0 text-meta leading-base text-muted" data-sign-in-coverage="">
            {wording.coverage}
          </p>
        ) : null}
      </div>
    </section>
  );
}
