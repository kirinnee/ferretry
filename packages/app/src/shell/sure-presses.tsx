/**
 * NO YES THAT NOBODY GAVE, for answers that stand in a list or in a place that changes by itself: card 1 goes (answered here or on another device, taken
 * back by its ferret) and card 2 stands where it stood, or the same card asks something else. No machine can see that slip: the press names card 2, and card 2
 * is open. So a press on a button inside `data-press-of` (whose question it is) counts only when
 *
 * - the finger or the key came DOWN on the same question, in the same version, that it lifts from;
 * - the button stood still there for half a second (`use-stood-still.ts`), and nothing of this kind was pressed in that time;
 * - the question did not change since the person had it open (`data-press-version`): the first press after a change sends nothing and says so, however late;
 * - it is no key that is held down.
 *
 * What lets nothing through (`data-press-at-once`: a No) need not have stood there. A press that counts for nothing is never silent: it says so where the finger is.
 */
import {
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { noteEarlyPress, noteRequestPress, useSlippedPress, useStoodStill } from './use-stood-still.ts';

const TOO_SOON = 'Too soon, not sent. Press again.';
const CHANGED = 'Not sent: this changed while you had it open. Look again, then press.';
const SAID_MS = 4_000;
/** Between the answers and the words under them. */
const SAID_GAP_PX = 6;

/** The button of a question that `target` is in, and that question as it stands now. */
const pressOn = (target: EventTarget | null) => {
  const button = target instanceof Element ? target.closest('button, [role="button"]') : null;
  const card = button?.closest<HTMLElement>('[data-press-of]');
  if (button === null || button.matches(':disabled') || card === null || card === undefined) return undefined;
  const { pressOf: of = '', pressVersion: version = '' } = card.dataset;
  return { button, card, of, version, name: `${of}@${version}` };
};

export function SurePresses({ children, className = '', ...rest }: ComponentPropsWithoutRef<'div'>) {
  const box = useRef<HTMLDivElement>(null);
  /** The version each question had when it first stood open here, or when the person was last told of another one. */
  const seen = useRef(new Map<string, string>());
  const buttons = useRef((): Iterable<Element> => {
    const here = new Map<string, string>();
    for (const card of box.current?.querySelectorAll<HTMLElement>('[data-press-of]') ?? []) {
      // In a row that is shut nobody has read it.
      if (card.closest('[hidden]') !== null) continue;
      const { pressOf: of = '', pressVersion: version = '' } = card.dataset;
      here.set(of, seen.current.get(of) ?? version);
    }
    seen.current = here;
    return box.current?.querySelectorAll('[data-press-of] button') ?? [];
  });
  const stood = useStoodStill(buttons, 'answers');
  const [said, setSaid] = useState<{ readonly words: string; readonly top: number } | undefined>();
  useEffect(() => {
    if (said === undefined) return undefined;
    const timer = setTimeout(() => setSaid(undefined), SAID_MS);
    return () => clearTimeout(timer);
  }, [said]);
  /** Where the finger or the key came down last. */
  const down = useRef<{ readonly name: string; readonly top: number } | undefined>(undefined);
  /** Under the answers: over them it would hide what they are about, or the answers. */
  const under = (card: Element): number =>
    card.getBoundingClientRect().bottom - (box.current?.getBoundingClientRect().top ?? 0) + SAID_GAP_PX;
  const slipped = useSlippedPress(() => setSaid({ words: TOO_SOON, top: down.current?.top ?? 0 }));

  const onDown = (event: PointerEvent): void => {
    const press = pressOn(event.target);
    down.current = press === undefined ? undefined : { name: press.name, top: under(press.card) };
    if (press !== undefined) slipped.down(press.button);
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const press = pressOn(event.target);
    if (press === undefined) return;
    if (event.repeat) event.preventDefault();
    else down.current = { name: press.name, top: under(press.card) };
  };
  const onClick = (event: MouseEvent): void => {
    const press = pressOn(event.target);
    if (press === undefined) return;
    slipped.clicked();
    const from = down.current?.name ?? press.name;
    down.current = undefined;
    const refuse = (words: string): void => {
      noteEarlyPress();
      event.preventDefault();
      event.stopPropagation();
      setSaid({ words, top: under(press.card) });
    };
    const known = seen.current.get(press.of);
    if (known !== undefined && known !== press.version) {
      seen.current.set(press.of, press.version);
      noteRequestPress();
      refuse(CHANGED);
      return;
    }
    // A pick or a Got it lets nothing through: it waits only for its own half second, never for a press that came too soon elsewhere.
    const isCalm = press.button.closest('[data-press-calm]') !== null;
    const counts =
      press.button.closest('[data-press-at-once]') === null ? stood.may(press.button, isCalm) : stood.quiet();
    if (from !== press.name || !counts) {
      refuse(TOO_SOON);
      return;
    }
    setSaid(undefined);
    stood.pressed();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it takes no press of its own, it holds back one that was meant for another question
    <div
      {...rest}
      className={`relative min-w-0 ${className}`}
      onClickCapture={onClick}
      onKeyDownCapture={onKey}
      onPointerDownCapture={onDown}
      ref={box}
    >
      {children}
      {said === undefined ? null : (
        // Over the card, never between its lines: words that made room for themselves would move the buttons again.
        <p
          className="kt-panel pointer-events-none absolute inset-x-2 z-20 mx-auto my-0 w-fit px-3 py-2 text-center text-cell leading-base text-fg"
          data-press-said=""
          role="status"
          style={{ top: said.top }}
        >
          {said.words}
        </p>
      )}
    </div>
  );
}
