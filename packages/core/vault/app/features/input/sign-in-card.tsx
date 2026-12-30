/**
 * THE SIGN-IN CARD (docs/input-requests.md, "A sign-in is one request"): one card, in one place, from the first step to the Save
 * question. Only what stands in it changes between steps; its head stays. The contract is `request.signIn`
 * (`contract/sign-in-run.ts`), the words and decisions are `lib/sign-in-card.ts`; this file only draws them.
 *
 * - THE ADDRESS is always in full: in the head the site the sign-in began at, and at every step the address THAT step goes to,
 *   with a lock only at `https`. It breaks after a dot, never inside a part, never with "…".
 * - THE VALUES live only in the fields' own DOM nodes until Send (as in `input-card.tsx`): the fields are uncontrolled and are
 *   keyed by their id, so a redraw of the card (a new step row, a changed digest) never touches a half typed value of the SAME
 *   field. They are emptied on Send and when the page is hidden; a Send that failed puts them back, because nothing was taken.
 * - SEND is the ordinary deliver, tied to the card the owner saw (`observedDigest`). STOP asks nothing. SAVE is its own route.
 */
import { RequestButtons, RequestEnd } from '@ferretry/app';
import { Button, Spinner } from '@ferretry/app/ui';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { padInputValue } from '../../../contract/index.ts';
import type { CodeSource, SignInCard as SignInCardData } from '../../../contract/sign-in-run.ts';
import type { InputRequest } from '../../../contract/index.ts';
import { cancelInput, deliverInput, saveSignIn } from '../../lib/input-api.ts';
import { inputFailure } from '../../lib/input-card.ts';
import {
  addressView,
  askedAlready,
  CODE_ASKED_EACH_TIME,
  CODE_FROM_CHOICES,
  CODE_FROM_QUESTION,
  CODE_LAST_WORDS,
  coversKey,
  DONE_WORDS,
  KEEP_WORDS,
  landedWords,
  neverSeesWords,
  NOT_ENCRYPTED,
  nowRow,
  openSteps,
  originFor,
  PERSON_WORDS,
  PHONE_NO_NUMBER,
  PHONE_PICK,
  PHONE_TITLE,
  pressedWords,
  SAVE_QUIET_WORDS,
  SAVE_FAILED_WORDS,
  SAVE_TITLE,
  SAVE_USES_WORDS,
  SAVED_CODE_ASKED,
  SAVED_CODE_MADE,
  SAVED_ONLY_WORDS,
  savingTimeOver,
  SEND_WORDS,
  SIGN_IN_WORDS,
  sleepWords,
  stepWords,
  STOP_WORDS,
  stoppedWords,
  TOO_LATE_WORDS,
  TYPED_WAITING_WORDS,
  twoSentences,
  TYPE_INSTEAD_WORDS,
  wrongWords,
} from '../../lib/sign-in-card.ts';
import { pressSend } from '../../lib/press-send.ts';
import { AlertTriangle, Eye, EyeOff, type VaultClient } from '../../shell.tsx';

interface SignInCardProps {
  readonly request: InputRequest;
  readonly client: VaultClient;
  readonly agentName?: string;
  /** Fixed clock for the Save question's time (tests); absent: the real one, ticking. */
  readonly now?: number;
  readonly onDone: () => void;
  readonly onRefresh?: () => void;
  readonly onHold?: (holding: boolean, settled?: string) => void;
  readonly embedded?: boolean;
}

type Step = SignInCardData['steps'][number];
type Role = 'username' | 'password' | 'code';

const ROW_NAME: Readonly<Record<Step['kind'], string>> = {
  username: 'Username',
  password: 'Password',
  login: 'Username and password',
  code: 'Code',
  phone: 'Your phone',
  person: 'Your turn',
};

const useNow = (fixed: number | undefined): number => {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [fixed]);
  return fixed ?? now;
};

/** A lock, drawn where an address is encrypted; the words are for a reader of the screen. */
function Lock() {
  return (
    <svg
      aria-label="encrypted"
      className="mr-1 inline-block shrink-0 align-[-2px] text-ok"
      data-sign-in-lock=""
      fill="none"
      height="14"
      role="img"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
      width="14"
    >
      <rect height="11" rx="2" width="16" x="4" y="11" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

/** One address in full: a lock only at https; broken after a dot and nowhere else; `xn--` form and the whole text again when long. */
function Address({ origin, big = false }: { readonly origin: string; readonly big?: boolean }) {
  const view = addressView(origin);
  return (
    <span className="flex min-w-0 max-w-full flex-col" data-sign-in-address="">
      <span className={`min-w-0 max-w-full ${big && !view.longPart ? 'text-ui' : 'text-meta'}`}>
        <span data-sign-in-address-text={view.text}>
          {view.parts.map((part, at) => (
            // A part stays whole; only a part longer than the whole line may break inside. The lock stands in front of the first
            // letter, in the first part, so it never has a line of its own. The text up to and including a part is its key.
            <span className="inline-block max-w-full [overflow-wrap:anywhere]" key={part.upTo}>
              {at === 0 && view.secure ? <Lock /> : null}
              {part.text}
            </span>
          ))}
        </span>
        {view.secure ? null : (
          <>
            {/* A real space, so a reader of the screen hears two words. */}{' '}
            <span className="text-warn" data-sign-in-not-encrypted="">
              {NOT_ENCRYPTED}
            </span>
          </>
        )}
      </span>
      {view.ascii === undefined ? null : (
        <span className="break-all font-mono text-meta text-fg" data-sign-in-ascii="">
          {view.ascii}
        </span>
      )}
    </span>
  );
}

/** A tick, drawn as text for a reader of the screen too. */
const Tick = () => (
  <span aria-hidden="true" className="text-ok">
    ✓
  </span>
);

/** A line above the field: a step that was sent, or one that runs. */
function RowLine({ row, running }: { readonly row: Step; readonly running: boolean }) {
  return (
    // A step that was sent needs no address: it stands in the head, at the box one types into and in the Save lines.
    <li
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui text-fg"
      data-sign-in-row={row.state}
      data-sign-in-row-kind={row.kind}
    >
      {running ? <Spinner size={16} /> : <Tick />}
      <span className="font-semibold">{ROW_NAME[row.kind]}</span>
      <span className="text-meta text-muted" data-sign-in-row-state="">
        {running ? TYPED_WAITING_WORDS : DONE_WORDS}
      </span>
    </li>
  );
}

/** A step that is not asked yet: ONE quiet line, no address (it comes when the step wakes up). */
function AsleepRow({ row }: { readonly row: Step }) {
  return (
    <li className="m-0 text-meta text-muted" data-sign-in-row="next" data-sign-in-row-kind={row.kind}>
      {sleepWords(row.kind)}
    </li>
  );
}

/** The saved account and every step one press covers, each with ITS address: what is not here is asked again. */
function SavedAccount({ card }: { readonly card: SignInCardData }) {
  const { saved } = card;
  if (saved === undefined) return null;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-sign-in-saved="">
      <p className="m-0 flex min-w-0 flex-col gap-1 text-ui text-fg">
        <strong className="font-semibold [overflow-wrap:anywhere]">{saved.label}</strong>
        {saved.username === undefined ? null : (
          <span className="break-all text-muted" data-sign-in-saved-username="">
            {saved.username}
          </span>
        )}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {openSteps(card).map((row, at) => (
          <li
            className="flex min-w-0 flex-col gap-1 text-ui text-fg"
            data-sign-in-covers={row.kind}
            // biome-ignore lint/suspicious/noArrayIndexKey: the steps of a sign-in are told apart by their place in it
            key={at}
          >
            <span className="flex min-w-0 flex-wrap items-center gap-x-2">
              <span className="font-semibold">{ROW_NAME[row.kind]}</span>
              {row.kind === 'code' ? (
                <span className="text-meta text-muted">{saved.makesCode ? SAVED_CODE_MADE : SAVED_CODE_ASKED}</span>
              ) : null}
            </span>
            <Address origin={row.origin} />
          </li>
        ))}
      </ul>
      <p className="m-0 text-meta text-muted" data-sign-in-saved-only="">
        {SAVED_ONLY_WORDS}
      </p>
    </div>
  );
}

/** Two buttons: each half the width on a phone, Send at the right; at a desk they sit at the right, as wide as their words. */
// In the Requests window the pair stands in the foot, under what scrolls. On a page it is STICKY: when the card is higher than the screen, the question
// scrolls above it and Stop and Send (Not now and Save) stand at the lower edge, on the card's own ground.
const ACTIONS =
  'sticky bottom-0 z-10 grid grid-cols-2 gap-2 bg-surface py-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end [&>*:only-child]:col-span-2';

const roleOf = (id: string): Role | undefined =>
  id === 'username' || id === 'password' || id === 'code' ? id : undefined;

export function SignInCard({
  request,
  client,
  agentName,
  now: fixedNow,
  onDone,
  onRefresh,
  onHold,
  embedded,
}: SignInCardProps) {
  const card = request.signIn;
  const who = agentName ?? 'The ferret';
  const now = useNow(fixedNow);
  const headingId = useId();
  const nodes = useRef(new Map<string, HTMLInputElement>());
  const formRef = useRef<HTMLFormElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const formId = useId();
  const [filled, setFilled] = useState<Readonly<Record<string, boolean>>>({});
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [emptied, setEmptied] = useState(false);
  // The name the owner typed, else the one the Save question brings: the card is open since the first step and `save` comes last,
  // so it is read at the question, never once when the card opens.
  const [typedName, setTypedName] = useState<string | undefined>(undefined);
  const name = typedName ?? card?.save?.name ?? '';
  // The answer to the Save question, once the machine took it: the question and both buttons are gone at that moment, only these words stay.
  const [savedWords, setSavedWords] = useState<string | null>(null);
  const [codeFrom, setCodeFrom] = useState<CodeSource | undefined>(undefined);
  /** "Save for next time, if the sign-in works": off until the owner ticks it, for this sign-in alone. */
  const [keep, setKeep] = useState(false);
  /** A saved account is offered and the owner would rather type. */
  const [typeInstead, setTypeInstead] = useState(false);
  const pending = useRef<string | null>(null);
  /** The owner has been in THIS card (a box or a button of it had the focus): only then may a box that wakes up take the focus. */
  const mine = useRef(false);
  /** The address of the step the card was at last: a value typed for one address is never left standing for another. */
  const stepOrigin = useRef<string | undefined>(undefined);

  const clear = useCallback((): void => {
    for (const node of nodes.current.values()) node.value = '';
    setFilled({});
  }, []);

  // A page sent to the background drops what was typed: nobody is watching it.
  useEffect(() => {
    const hide = (): void => {
      if (document.visibilityState !== 'hidden') return;
      if ([...nodes.current.values()].some(node => node.value !== '')) setEmptied(true);
      clear();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      for (const node of nodes.current.values()) node.value = '';
    };
  }, [clear]);

  /** The saved account one press signs in with: then no box is drawn, until the owner says they would rather type. */
  const saved = card?.phase === 'ask' && !typeInstead ? card.saved : undefined;
  const askedIds = card?.phase === 'ask' && saved === undefined ? request.fields.map(field => field.id) : [];
  const askedKey = askedIds.join(',');
  const nowAt = card?.steps.findIndex(each => each.state === 'now') ?? -1;
  /** Which step of which sign-in the card is at: what belongs to one step is dropped when it changes. */
  const stepKey = `${request.id}|${card?.phase ?? ''}|${nowAt}|${askedKey}`;

  // A new sign-in in the same place starts with nothing of the one before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when the request is another one
  useEffect(() => {
    setTypedName(undefined);
    setSavedWords(null);
    setCodeFrom(undefined);
    setKeep(false);
    setTypeInstead(false);
    pending.current = null;
    mine.current = false;
  }, [request.id]);

  // The step is at another address of the sign-in: a password typed but not sent is emptied, so it cannot be sent to the new one.
  const hereOrigin = card?.steps[nowAt]?.origin;
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when the address of the step changes
  useEffect(() => {
    if (stepOrigin.current !== undefined && hereOrigin !== undefined && stepOrigin.current !== hereOrigin) {
      for (const node of nodes.current.values()) node.value = '';
      setFilled({});
    }
    if (hereOrigin !== undefined) stepOrigin.current = hereOrigin;
  }, [hereOrigin]);

  // What belongs to one step (a shown password, a refusal, "Emptied because") is gone when the step is another one, and the
  // filled marks are read again from the boxes that stand now.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs when the step changes
  useEffect(() => {
    setRevealed(new Set());
    setFailure(null);
    setEmptied(false);
    setFilled(
      Object.fromEntries(
        askedKey
          .split(',')
          .filter(id => id !== '')
          .map(id => [id, (nodes.current.get(id)?.value ?? '') !== '']),
      ),
    );
  }, [stepKey]);

  // A box that wakes up takes the focus only when the owner was already in THIS card and types nowhere else.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs again when the step or the sending changes
  useEffect(() => {
    if (askedKey === '' || sending || !mine.current) return;
    const active = document.activeElement;
    const typing = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
    if (typing && formRef.current?.contains(active) === true) return;
    if (typing) return;
    nodes.current.get(askedKey.split(',')[0] ?? '')?.focus();
  }, [askedKey, stepKey, sending, request.observedDigest]);

  // On a phone the keyboard never covers the field and its button: both are brought into view when a box takes the focus
  // and again whenever the visible area changes (the keyboard coming up).
  const keepInView = useCallback((): void => {
    actionsRef.current?.scrollIntoView?.({ block: 'nearest' });
    // Last, for the box itself matters most, and in the window its buttons stand in the foot anyway.
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && formRef.current?.contains(active) === true)
      active.scrollIntoView?.({ block: 'nearest' });
  }, []);
  useEffect(() => {
    const viewport = window.visualViewport;
    const onResize = (): void => {
      const active = document.activeElement;
      if (active instanceof HTMLInputElement && formRef.current?.contains(active) === true) keepInView();
    };
    viewport?.addEventListener('resize', onResize);
    return () => viewport?.removeEventListener('resize', onResize);
  }, [keepInView]);

  if (card === undefined) return null;

  const asking = card.phase === 'ask' && askedIds.length > 0;
  const allFilled = askedIds.length > 0 && askedIds.every(id => filled[id] === true);
  const off = sending || request.observedDigest === undefined;
  // The amber box belongs to the question: once the new value is being typed, the old refusal is over.
  const wrong = card.phase === 'ask' ? wrongWords(card) : undefined;
  const save = card.save;
  const over = save !== undefined && savingTimeOver(save.until, now);
  // The mark is offered only with every field at once, and only when a password stands among them.
  const keepOffered = asking && card.mode === 'all' && askedIds.includes('password');
  const hasCode = card.steps.some(row => row.kind === 'code');
  const here = nowRow(card);

  const restore = (values: ReadonlyMap<string, string>): void => {
    for (const [id, value] of values) {
      const node = nodes.current.get(id);
      if (node !== undefined && node.value === '') node.value = value;
    }
    setFilled(previous => {
      const next = { ...previous };
      for (const [id, value] of values) if (value !== '') next[id] = true;
      return next;
    });
  };

  const send = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (off || !allFilled || request.observedDigest === undefined) return;
    const values = new Map<string, string>();
    for (const id of askedIds) values.set(id, nodes.current.get(id)?.value ?? '');
    // A box that stands empty (the step changed under the press) sends nothing.
    if ([...values.values()].some(value => value === '')) return;
    const fields = [...values].map(([field, value]) => ({ field, padded: padInputValue(value) }));
    await deliver({ fields, ...(keepOffered && keep ? { keepIfWorked: true } : {}) }, values);
  };

  /** THE PRESS ON A SAVED ACCOUNT: its handle and nothing else. The daemon types it at the steps this card shows. */
  const signInWithSaved = async (): Promise<void> => {
    if (off || saved === undefined) return;
    await deliver({ entry: saved.entry }, new Map());
  };

  const deliver = async (
    answer: Readonly<Record<string, unknown>>,
    values: ReadonlyMap<string, string>,
  ): Promise<void> => {
    // The address of the step these values were typed for: they go back into the boxes only while the card still stands there.
    const sentAt = stepOrigin.current;
    // The boxes are emptied NOW: the values are in `answer` and `values` only, for the length of this call.
    clear();
    setSending(true);
    setFailure(null);
    setEmptied(false);
    onHold?.(true);
    const press = pending.current ?? crypto.randomUUID();
    pending.current = press;
    try {
      const result = await deliverInput(client, request, {
        deliveryId: press,
        observedDigest: request.observedDigest,
        submit: false,
        ...answer,
      } as Parameters<typeof deliverInput>[2]);
      pending.current = null;
      if (result.state === 'pending') {
        onHold?.(false);
        onRefresh?.();
      } else {
        onHold?.(false, 'Sent.');
        onDone();
      }
    } catch (cause) {
      const said = inputFailure(cause, 'sign-in');
      // A refusal the daemon gave is final for that press; a lost answer keeps its id, so it cannot type twice.
      if (said.definitive) pending.current = null;
      // Nothing was taken: what the owner typed goes back into its boxes, unless the card has moved on to another address.
      if (stepOrigin.current === sentAt) restore(values);
      setFailure(said.text);
      onHold?.(false);
      onRefresh?.();
    } finally {
      setSending(false);
    }
  };

  const stop = async (): Promise<void> => {
    // What was typed and not sent is thrown away now: Stop asks nothing and keeps nothing.
    clear();
    setSending(true);
    try {
      await cancelInput(client, request);
      onHold?.(false, stoppedWords(card));
      onDone();
    } catch (cause) {
      setFailure(inputFailure(cause, 'sign-in').text);
    } finally {
      setSending(false);
    }
  };

  const answerSave = async (choice: 'save' | 'not_now'): Promise<void> => {
    setSending(true);
    setFailure(null);
    try {
      const result = await saveSignIn(client, request, {
        choice,
        ...(choice === 'save' && name.trim() !== '' ? { name: name.trim() } : {}),
        // The daemon keeps where the code came from with the way, whichever button was pressed.
        ...(codeFrom !== undefined ? { codeFrom } : {}),
      });
      // A Save that did not go through is no answer: the machine keeps the question (it says so and offers Close), so the card is read again and stays until it is closed.
      if (choice === 'save' && !result.saved) {
        onHold?.(false);
        onRefresh?.();
        return;
      }
      onHold?.(false, result.sentence);
      setSavedWords(result.sentence);
      onDone();
    } catch (cause) {
      setFailure(inputFailure(cause, 'sign-in').text);
    } finally {
      setSending(false);
    }
  };

  const fieldsBlock: ReactNode = asking ? (
    <li className="flex min-w-0 flex-col gap-3" data-sign-in-fields="" key="fields">
      {request.fields.map(field => {
        const role = roleOf(field.id);
        const secret = role === 'password';
        const shown = revealed.has(field.id);
        const id = `${headingId}-${field.id}`;
        const sees = role === undefined ? undefined : neverSeesWords(role, who);
        return (
          <div className="flex min-w-0 flex-col gap-1" data-sign-in-field={field.id} key={field.id}>
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <label className="m-0 text-ui font-semibold text-fg" htmlFor={id}>
                {field.label}
              </label>
              <Address origin={originFor(card, role)} />
            </div>
            <div className="flex min-w-0 items-stretch gap-2">
              <input
                autoCapitalize="off"
                autoComplete={role === 'code' ? 'one-time-code' : role === 'username' ? 'username' : 'off'}
                className="min-h-[48px] w-full min-w-0 rounded-panel border-2 border-accent bg-surface px-2 text-ui text-fg"
                data-input-field={field.id}
                disabled={sending}
                id={id}
                inputMode={role === 'code' ? 'numeric' : undefined}
                onChange={event => {
                  const has = event.currentTarget.value !== '';
                  setFilled(previous => (previous[field.id] === has ? previous : { ...previous, [field.id]: has }));
                  if (has) setEmptied(false);
                }}
                onFocus={() => setTimeout(keepInView, 300)}
                onKeyDown={event => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  pressSend(actionsRef.current, event.repeat);
                }}
                ref={node => {
                  if (node === null) nodes.current.delete(field.id);
                  else nodes.current.set(field.id, node);
                }}
                spellCheck={false}
                type={secret && !shown ? 'password' : 'text'}
              />
              {secret ? (
                <Button
                  aria-label={shown ? 'Hide the password' : 'Show the password'}
                  aria-pressed={shown}
                  className="min-h-[48px] min-w-[48px] justify-center"
                  onClick={() =>
                    setRevealed(previous => {
                      const next = new Set(previous);
                      if (next.has(field.id)) next.delete(field.id);
                      else next.add(field.id);
                      return next;
                    })
                  }
                  type="button"
                >
                  {shown ? <EyeOff size={16} /> : <Eye size={16} />}
                </Button>
              ) : null}
            </div>
            {sees === undefined ? null : (
              <p className="m-0 text-meta text-muted" data-sign-in-never-sees="">
                {sees}
              </p>
            )}
            {role === 'code' && card.mode === 'all' && askedIds.length > 1 ? (
              <p className="m-0 text-meta text-muted" data-sign-in-code-last="">
                {CODE_LAST_WORDS}
              </p>
            ) : null}
          </div>
        );
      })}
      {keepOffered ? (
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-ui text-fg" data-sign-in-keep="">
          <input
            checked={keep}
            className="h-[18px] w-[18px] shrink-0"
            disabled={sending}
            onChange={event => setKeep(event.currentTarget.checked)}
            type="checkbox"
          />
          {KEEP_WORDS}
        </label>
      ) : null}
    </li>
  ) : null;

  // The steps in the order the site asked them; the boxes stand in the place of the step that is asked now.
  const rows: ReactNode[] = [];
  /** Steps not asked yet: one quiet line each, after the buttons, so the box, its sentence and Send are seen together. */
  const sleeping: ReactNode[] = [];
  let placed = false;
  // At the Save question the steps are gone: "Signed in", then the question (they stand in its lines anyway).
  if (card.phase !== 'save')
    card.steps.forEach((row, at) => {
      const key = `row-${at}`;
      if (row.state === 'done') rows.push(<RowLine key={key} row={row} running={false} />);
      else if (row.state === 'now') {
        if (asking) {
          placed = true;
          rows.push(fieldsBlock);
        } else if (card.phase === 'typing') rows.push(<RowLine key={key} row={row} running />);
      } else if (saved === undefined && !(asking && askedAlready(row, askedIds)))
        sleeping.push(<AsleepRow key={key} row={row} />);
    });
  // A card that asks for a box with no row to stand in (the daemon moved on first) still shows the box.
  if (asking && !placed) rows.push(fieldsBlock);

  /** What came of a press that did not go through: beside the buttons, and in the card where it has none. */
  const refused =
    failure === null ? null : (
      <p className="m-0 text-ui text-err" data-input-failure="" role="alert">
        {failure}
      </p>
    );

  const phone = card.phase === 'person' && here?.kind === 'phone';
  const person = card.phase === 'person' && !phone;

  return (
    <form
      aria-labelledby={headingId}
      className={`mx-auto flex w-full min-w-0 max-w-[460px] flex-col gap-3${embedded === true ? '' : ' kt-panel p-[16px]'}`}
      data-sign-in-card=""
      data-sign-in-phase={card.phase}
      data-takes-value=""
      id={formId}
      onBlurCapture={event => {
        // The focus went to something outside the card: the owner is no longer in it.
        if (event.relatedTarget instanceof Node && formRef.current?.contains(event.relatedTarget) !== true)
          mine.current = false;
      }}
      onFocusCapture={() => {
        mine.current = true;
      }}
      onSubmit={event => void send(event)}
      ref={formRef}
    >
      <div className="flex min-w-0 flex-col gap-1" data-sign-in-head="">
        {embedded === true ? null : (
          <span className="text-meta text-muted" data-sign-in-who="">
            {who} signs in
          </span>
        )}
        <h2 className="m-0 flex min-w-0 flex-col gap-1 text-[20px] font-semibold text-fg" id={headingId}>
          <span>Sign in to</span>
          <Address big origin={card.start} />
        </h2>
        <span className="text-ui text-accent" data-sign-in-step="">
          {stepWords(card)}
        </span>
      </div>

      {wrong === undefined ? null : (
        <div
          className="m-0 flex items-start gap-2 rounded-panel border border-warn-border bg-warn-bg p-panel text-ui text-fg"
          data-sign-in-wrong=""
          role="alert"
        >
          <AlertTriangle aria-hidden="true" className="mt-[2px] shrink-0 text-warn" size={16} />
          <p className="m-0">
            <strong className="[font-weight:650]">{twoSentences(wrong)[0]}</strong> {twoSentences(wrong)[1]}
          </p>
        </div>
      )}

      {rows.length === 0 ? null : (
        <div className="relative min-w-0">
          <ul className="m-0 flex list-none flex-col gap-3 p-0">{rows}</ul>
          {asking ? <RequestEnd /> : null}
        </div>
      )}

      {saved === undefined ? null : (
        <div className="relative flex min-w-0 flex-col gap-1">
          <SavedAccount card={card} />
          <Button
            className="min-h-[44px] self-start"
            data-sign-in-type-instead=""
            disabled={sending}
            onClick={() => setTypeInstead(true)}
            type="button"
          >
            {TYPE_INSTEAD_WORDS}
          </Button>
          <RequestEnd />
        </div>
      )}

      {phone ? (
        <div className="flex min-w-0 flex-col gap-1" data-sign-in-phone="">
          <p className="m-0 text-ui font-semibold text-fg">{PHONE_TITLE}</p>
          {card.number === undefined ? (
            <p className="m-0 text-ui text-muted">{PHONE_NO_NUMBER}</p>
          ) : (
            <>
              <p className="m-0 text-[44px] font-semibold leading-none text-fg" data-sign-in-number="">
                {card.number}
              </p>
              <p className="m-0 text-ui text-muted">{PHONE_PICK}</p>
            </>
          )}
        </div>
      ) : null}
      {person ? (
        <p className="m-0 text-ui text-fg" data-sign-in-person="">
          {PERSON_WORDS}
        </p>
      ) : null}

      {emptied ? (
        <p className="m-0 text-meta text-muted" data-sign-in-emptied="">
          Emptied because you left this page. Type it again.
        </p>
      ) : null}
      {failure === null || !(over || (save === undefined && card.phase === 'save')) ? null : refused}

      {savedWords !== null ? (
        <p className="m-0 text-ui text-fg" data-sign-in-save-answered="" role="status">
          {savedWords}
        </p>
      ) : save?.failed === true ? (
        <div className="flex min-w-0 flex-col gap-3" data-sign-in-save-failed="">
          <p className="m-0 text-ui text-fg" role="alert">
            {SAVE_FAILED_WORDS}
          </p>
          <RequestButtons says={refused}>
            {() => (
              <div className={ACTIONS} ref={actionsRef}>
                <Button
                  className="min-h-[44px] w-full sm:w-auto"
                  data-request-at-once=""
                  data-sign-in-not-now=""
                  disabled={sending}
                  onClick={() => void answerSave('not_now')}
                  type="button"
                >
                  Close
                </Button>
              </div>
            )}
          </RequestButtons>
        </div>
      ) : save !== undefined ? (
        <div className="flex min-w-0 flex-col gap-3" data-sign-in-save="">
          <p className="m-0 text-ui font-semibold text-fg">{SAVE_TITLE}</p>
          <label className="flex min-w-0 flex-col gap-1 text-meta text-muted">
            Name
            <input
              className="min-h-[48px] w-full min-w-0 rounded-panel border border-border-strong bg-surface px-2 text-ui text-fg"
              data-sign-in-save-name=""
              // Untouched, it is the card's own words and not the owner's: the window may give way to an answer given elsewhere.
              data-request-prefilled={typedName === undefined ? '' : undefined}
              disabled={sending || over}
              maxLength={120}
              onChange={event => setTypedName(event.currentTarget.value)}
              type="text"
              value={name}
            />
          </label>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-sign-in-save-uses="">
            {save.uses.map(use => (
              // The address stands under its row for BOTH: one place, whatever room either has.
              <li className="flex min-w-0 flex-col gap-1" data-sign-in-use={use.role} key={use.role}>
                <span className="flex min-w-0 items-center gap-2 text-ui text-fg">
                  <Tick />
                  <span className="font-semibold">{use.role === 'username' ? 'Username' : 'Password'}</span>
                  {use.role === 'username' && save.username !== undefined ? (
                    <span className="break-all text-muted" data-sign-in-save-username="">
                      {save.username}
                    </span>
                  ) : null}
                </span>
                <Address origin={use.origin} />
              </li>
            ))}
            {hasCode ? (
              <li className="flex items-center gap-2 text-ui text-fg" data-sign-in-use="code">
                <span className="font-semibold">Code:</span> <span className="text-muted">{CODE_ASKED_EACH_TIME}</span>
              </li>
            ) : null}
          </ul>
          {/* The three quiet lines: one size, 6 px apart. */}
          <div className="flex min-w-0 flex-col gap-[6px]" data-sign-in-save-lines="">
            <p className="m-0 text-[14px] text-muted lg:text-[13px]" data-sign-in-save-only="">
              {SAVE_USES_WORDS}
            </p>
            {save.pressed === undefined ? null : (
              <p className="m-0 text-[14px] text-muted lg:text-[13px]" data-sign-in-pressed="">
                {pressedWords(save.pressed)}
              </p>
            )}
            {save.landed === undefined ? null : (
              <p className="m-0 text-[14px] text-muted lg:text-[13px]" data-sign-in-landed="">
                {landedWords(save.landed)}
              </p>
            )}
          </div>
          {save.askCodeFrom ? (
            <div className="flex min-w-0 flex-col gap-2" data-sign-in-code-from="">
              <span className="text-ui text-fg" id={`${headingId}-from`}>
                {CODE_FROM_QUESTION}
              </span>
              <div aria-labelledby={`${headingId}-from`} className="flex flex-wrap gap-2" role="radiogroup">
                {CODE_FROM_CHOICES.map(([value, words]) => (
                  <Button
                    aria-checked={codeFrom === value}
                    className="min-h-[44px]"
                    data-sign-in-code-from-choice={value}
                    disabled={sending || over}
                    key={value}
                    onClick={() => setCodeFrom(codeFrom === value ? undefined : value)}
                    role="radio"
                    type="button"
                    variant={codeFrom === value ? 'primary' : undefined}
                  >
                    {words}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          <p className="m-0 text-meta text-muted" data-sign-in-save-quiet="">
            {SAVE_QUIET_WORDS}
          </p>
          {over ? (
            <p className="m-0 text-ui text-warn" data-sign-in-too-late="" role="status">
              {TOO_LATE_WORDS}
            </p>
          ) : (
            <RequestButtons says={refused}>
              {look => (
                <div className={ACTIONS} ref={actionsRef}>
                  <Button
                    className="min-h-[44px] w-full sm:w-auto"
                    data-request-at-once=""
                    data-sign-in-not-now=""
                    disabled={sending}
                    onClick={() => void answerSave('not_now')}
                    type="button"
                  >
                    Not now
                  </Button>
                  {look ?? (
                    <Button
                      busy={sending}
                      busyLabel="Saving…"
                      className="min-h-[44px] w-full justify-center sm:w-auto"
                      data-sign-in-save-button=""
                      disabled={sending || name.trim() === ''}
                      onClick={() => void answerSave('save')}
                      type="button"
                      variant="primary"
                    >
                      Save
                    </Button>
                  )}
                </div>
              )}
            </RequestButtons>
          )}
        </div>
      ) : card.phase === 'save' ? null : (
        <RequestButtons says={refused}>
          {look => (
            <div className={ACTIONS} ref={actionsRef}>
              <Button
                className="min-h-[44px] w-full sm:w-auto"
                data-input-cancel=""
                data-request-at-once=""
                disabled={sending}
                onClick={() => void stop()}
                type="button"
              >
                {STOP_WORDS}
              </Button>
              {saved !== undefined ? (
                (look ?? (
                  <Button
                    busy={sending}
                    busyLabel="Signing in…"
                    className="min-h-[44px] w-full justify-center sm:w-auto"
                    // The card keeps one version while its steps change. THIS button says yes to the steps it covers: other steps make it
                    // another button, so it takes no press until it has stood still anew (`use-stood-still.ts`).
                    data-press-version={coversKey(card)}
                    data-sign-in-with-saved=""
                    disabled={off}
                    onClick={() => void signInWithSaved()}
                    type="button"
                    variant="primary"
                  >
                    {SIGN_IN_WORDS}
                  </Button>
                ))
              ) : !asking ? null : allFilled && look !== undefined ? (
                look
              ) : (
                <Button
                  // At another step or address it is another button: its half second begins anew.
                  key={`${stepKey} ${hereOrigin ?? ''}`}
                  busy={sending}
                  busyLabel="Sending…"
                  className="min-h-[44px] w-full justify-center sm:w-auto"
                  data-input-send=""
                  disabled={off || !allFilled}
                  data-waits-for-typing={off ? undefined : ''}
                  form={formId}
                  type="submit"
                  variant="primary"
                >
                  {SEND_WORDS}
                </Button>
              )}
            </div>
          )}
        </RequestButtons>
      )}
      {sleeping.length === 0 ? null : <ul className="m-0 flex list-none flex-col gap-1 p-0">{sleeping}</ul>}
    </form>
  );
}
