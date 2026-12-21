import { useCallback, useEffect, useRef, useState } from 'react';
import { ConfirmToSee } from './confirm-to-see.tsx';
import { Dialog } from './dialog.tsx';
import { Button } from './primitives.tsx';

/** Values live only in an uncontrolled box, never a cache, attribute, persisted state or notification. */
export function OwnerReveal({
  title,
  context,
  reveal,
}: {
  readonly title: string;
  readonly context?: string;
  readonly reveal: () => Promise<string>;
}) {
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(30);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const attachValue = useCallback((node: HTMLTextAreaElement | null) => {
    if (box.current !== null && box.current !== node) box.current.value = '';
    box.current = node;
  }, []);
  const generation = useRef(0);
  const deadline = useRef(0);
  const clear = useCallback(() => {
    generation.current += 1;
    if (box.current !== null) box.current.value = '';
    setVisible(false);
    setOpen(false);
    setBusy(false);
    setCopied(false);
    setError(null);
  }, []);
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState !== 'visible') clear();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', clear);
    return () => {
      generation.current += 1;
      if (box.current !== null) box.current.value = '';
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', clear);
    };
  }, [clear]);
  useEffect(() => {
    if (!visible) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline.current - Date.now()) / 1_000));
      setSeconds(left);
      if (left === 0) clear();
    };
    const timer = window.setInterval(tick, 200);
    const timeout = window.setTimeout(clear, Math.max(0, deadline.current - Date.now()));
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(timeout);
    };
  }, [visible, clear]);
  const confirm = async () => {
    const attempt = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      const value = await reveal();
      if (generation.current !== attempt || box.current === null) return;
      box.current.value = value;
      deadline.current = Date.now() + 30_000;
      setSeconds(30);
      setVisible(true);
    } catch (cause) {
      if (generation.current === attempt)
        setError(
          typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'reveal_rate_limited'
            ? 'Ten reveal attempts have already been made this hour. Try again after an hour.'
            : 'Nothing was revealed. Confirm again to retry.',
        );
    } finally {
      if (generation.current === attempt) setBusy(false);
    }
  };
  return (
    <>
      <Button
        type="button"
        className="min-h-[44px] max-w-full min-w-0"
        aria-label={`Reveal ${title}${context === undefined ? '' : ` · ${context}`}`}
        title={`Reveal ${title}`}
        onClick={() => setOpen(true)}
      >
        <span className="min-w-0 truncate">Reveal {title}</span>
      </Button>
      <Dialog open={open} onClose={clear} title={title} closeLabel="Hide" width="30rem">
        <div className="flex min-w-0 flex-col gap-3" data-owner-reveal="">
          {context === undefined ? null : <p className="m-0 break-words text-cell text-muted">{context}</p>}
          {!visible && !busy ? (
            <ConfirmToSee
              line="Your passkey is required for this value, every time."
              onConfirm={() => {
                void confirm();
              }}
            />
          ) : null}
          {busy ? (
            <p role="status" className="m-0 text-cell text-muted">
              Confirming with your passkey…
            </p>
          ) : null}
          <textarea
            ref={attachValue}
            hidden={!visible}
            readOnly
            aria-label="Revealed value"
            autoComplete="current-password"
            spellCheck={false}
            className="mono min-h-[6rem] w-full resize-none rounded-control border border-border bg-surface p-3 text-ui text-fg"
          />
          {visible ? (
            <>
              <p role="timer" className="m-0 text-meta text-muted">
                Hides in {seconds} seconds
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  className="min-h-[44px]"
                  onClick={() => {
                    if (Date.now() >= deadline.current) {
                      clear();
                      return;
                    }
                    const copiedGeneration = generation.current;
                    if (box.current !== null)
                      void navigator.clipboard
                        .writeText(box.current.value)
                        .then(() => {
                          if (generation.current === copiedGeneration) setCopied(true);
                        })
                        .catch(() => {
                          if (generation.current === copiedGeneration) setError('The clipboard is unavailable.');
                        });
                  }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </Button>
                <Button type="button" className="min-h-[44px]" onClick={clear}>
                  Hide
                </Button>
              </div>
            </>
          ) : null}
          {error === null ? null : (
            <p role="alert" className="m-0 text-cell text-err">
              {error}
            </p>
          )}
        </div>
      </Dialog>
    </>
  );
}
