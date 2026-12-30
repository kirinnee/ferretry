/**
 * ONE CODE, ONE REQUEST, for every sign-in that takes something back (the button rule, rule 3).
 *
 * A paste is judged where it landed (`judgePaste`: whole, and made for the running link) and sent by itself when it looks whole;
 * Enter and the button [Check] are the person's own press and send what was typed once, even when it does not look whole. A code
 * that belongs to an earlier link is never sent by anything. However many of these arrive (paste + Enter + the button, a double
 * press, a paste during a check) only the first holds the place until its answer is in: ONE request.
 *
 * The value is read once from the field's own live value, the field is emptied the moment it is sent, and it is never kept in
 * state, an attribute, a log or an error: the sentences below name no part of it. A field that empties by itself is never shown
 * empty and silent: while a value is out a filled, locked row stands in its place, and one emptied because the page was left says so.
 */
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useOneAtATime } from './one-at-a-time.ts';
import { type PasteKind, judgePaste } from './paste-judge.ts';
import { Button } from './primitives.tsx';
import { SecretInput, useSecretField } from './secret-field.tsx';
import { SentValue } from './sent-value.tsx';

type TakeHow = 'paste' | 'enter' | 'button';

export interface OneCode {
  /** Judge what is in the field and, when it may go, send it. */
  readonly take: (how: TakeHow) => void;
  /** Why the page did not send what was pasted (a sentence that never contains it). Absent: nothing to say. */
  readonly said: string | undefined;
  /** A request is out. */
  readonly sending: boolean;
  /** Forget the sentence (a new link, a new try). */
  readonly forget: () => void;
}

/** The secret field drops what was typed when its page is hidden (`secret-field.tsx`); a person who comes back is told. */
const EMPTIED = 'You left this page, so the field was emptied. Copy it again and paste it here.';

export function useOneCode(options: {
  readonly kind: PasteKind;
  /** The link of the running sign-in: the state a code must belong to. */
  readonly link: string | undefined;
  readonly read: () => string;
  readonly clear: () => void;
  /** Whether anything is in the field. */
  readonly filled: boolean;
  /** Sends the value; resolves when the answer is in. */
  readonly send: (value: string) => Promise<unknown>;
}): OneCode {
  const { kind, link, read, clear, filled, send } = options;
  const [said, setSaid] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const guard = useOneAtATime();
  const latest = useRef({ link, send, filled });
  latest.current = { link, send, filled };
  useEffect(() => {
    const hide = (): void => {
      // The field empties itself on the same event; what this hook last drew still knows that something was in it.
      if (document.visibilityState === 'hidden' && latest.current.filled) setSaid(EMPTIED);
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  const take = useCallback(
    (how: TakeHow): void => {
      const value = read().trim();
      if (value === '') return;
      const verdict = judgePaste(kind, value, latest.current.link);
      if (verdict.kind === 'old') {
        clear();
        setSaid(verdict.words);
        return;
      }
      if (verdict.kind === 'not-whole' && how === 'paste') {
        setSaid(verdict.words);
        return;
      }
      setSaid(undefined);
      void guard(async () => {
        clear();
        setSending(true);
        try {
          await latest.current.send(value);
        } finally {
          setSending(false);
        }
      });
    },
    [clear, guard, kind, read],
  );
  return { take, said, sending, forget: useCallback(() => setSaid(undefined), []) };
}

export interface SignInCodeProps {
  readonly id: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly kind: PasteKind;
  readonly link: string | undefined;
  readonly send: (value: string) => Promise<unknown>;
  /** Who is asked with it ("Claude"), for the sentence that says it was taken. */
  readonly asks: string;
  /** The machine has a value and its answer is still out: the locked row stands, whoever sent it. */
  readonly taken?: boolean;
  /** A sentence from the answer of the machine ("Claude did not accept that code."), shown at the field. */
  readonly problem?: string | undefined;
  /** The page is busy with something else: the field and the button wait. */
  readonly disabled?: boolean;
  readonly className?: string;
  /** Extra words under the field (what is kept, what is not). */
  readonly children?: ReactNode;
}

/** Said the moment a value is sent, and once its answer is late. */
export const takenWords = (asks: string): string => `Got it. Asking ${asks}, this usually takes a few seconds.`;
export const lateWords = (asks: string): string =>
  `${asks} has not answered yet. You can wait, or start over with a new link.`;

/** The field a person brings a code or an address back to, with its [Check] and the one sentence under it. */
export function SignInCode({
  id,
  label,
  placeholder,
  kind,
  link,
  send,
  asks,
  taken = false,
  problem,
  disabled = false,
  className,
  children,
}: SignInCodeProps) {
  const field = useSecretField(typed => typed.trim().length);
  const one = useOneCode({ kind, link, read: field.read, clear: field.clear, filled: field.filled, send });
  const words = one.said ?? problem;
  if (one.sending || taken)
    return (
      <div className={className} data-sign-in-code="sent">
        <SentValue label={label} words={takenWords(asks)} late={lateWords(asks)} />
        {children}
      </div>
    );
  return (
    <div className={className} data-sign-in-code="">
      <label htmlFor={id} className="block text-ui font-semibold text-fg">
        {label}
      </label>
      <div className="mt-2 flex min-w-0 items-center gap-2">
        <SecretInput
          id={id}
          field={field}
          className="kt-input min-w-0 flex-1 font-mono text-meta"
          placeholder={placeholder}
          readOnly={disabled}
          aria-describedby={`${id}-said`}
          aria-invalid={words === undefined ? undefined : true}
          onPaste={() => setTimeout(() => one.take('paste'), 0)}
          onKeyDown={event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            one.take('enter');
          }}
        />
        <Button
          type="button"
          variant="secondary"
          disabled={disabled || !field.filled}
          onClick={() => one.take('button')}
          data-sign-in-check=""
        >
          Check
        </Button>
      </div>
      <p
        id={`${id}-said`}
        role="status"
        className={words === undefined ? 'sr-only' : 'm-0 mt-2 text-ui leading-base text-warn'}
        data-sign-in-code-said=""
      >
        {words ?? ''}
      </p>
      {children}
    </div>
  );
}
