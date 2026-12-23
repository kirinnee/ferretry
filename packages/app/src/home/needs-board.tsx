/**
 * WHAT "NEEDS YOU" HOLDS, COUNTED IN ONE PLACE. Every plugin that can need the person draws its own lines (`HOME_SLOTS.needs`) and
 * says here how many it drew, or that it does not know yet, or that it could not find out. The page then says one true thing: a
 * number, a calm line when every plugin has answered with none, or what could not be checked. It never says "nothing" too early.
 */
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

/**
 * A BUSY DAY DOES NOT PUSH THE REST OF THE PAGE AWAY: this many lines stand, and one button opens the others. The lines keep their
 * places; which ones stand is decided by how loud they are, so work that is blocked is never behind the button.
 */
export const NEEDS_VISIBLE = 6;

/** How loud a line is: `err` stops work, `accent` is a question, `warn` will need you, `quiet` can wait. */
export type NeedTone = 'err' | 'warn' | 'accent' | 'quiet';
const LOUDNESS: Readonly<Record<NeedTone, number>> = { err: 1, accent: 2, warn: 3, quiet: 4 };

interface DrawnLine {
  readonly node: Element;
  readonly tone: NeedTone;
  /** Never behind the button, however many lines there are. */
  readonly keep: boolean;
}

/** The lines that wait behind the button: none until more than one would. */
export function foldedLines(lines: readonly DrawnLine[], visible = NEEDS_VISIBLE): ReadonlySet<Element> {
  if (lines.length <= visible + 1) return new Set();
  const loudest = [...lines]
    .sort((a, b) => (a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map((line, at) => ({ line, at }))
    .sort(
      (a, b) => (a.line.keep ? 0 : LOUDNESS[a.line.tone]) - (b.line.keep ? 0 : LOUDNESS[b.line.tone]) || a.at - b.at,
    )
    .map(({ line }) => line);
  return new Set(loudest.filter((line, at) => at >= visible && !line.keep).map(line => line.node));
}

interface Fold {
  readonly draw: (line: DrawnLine) => () => void;
  readonly folded: ReadonlySet<Element>;
  readonly open: boolean;
  readonly toggle: () => void;
}
const FoldContext = createContext<Fold | undefined>(undefined);

/**
 * `undefined`: still reading, nothing drawn. A number: that many lines are drawn, and that is known to be all of them NOW. Anything less
 * sure is a {@link NeedsSaid}: a page says "nothing" only on sure answers.
 */
export type NeedsAnswer = undefined | number | NeedsSaid;

/** A word with more to it than a number. Without `failed` and `reading` it is a sure answer, like a number. */
export interface NeedsSaid {
  /** What could not be checked, in the owner's words ("sign-ins"). Said also when an OLD answer stands: its lines may stay, the all-clear may not. */
  readonly failed?: string;
  /** What is drawn is not known to be all of it yet (a copy from last time, a read still out). */
  readonly reading?: true;
  /** The lines that stand. */
  readonly drawn?: number;
  /** How many open asks on the owner those lines stand for, for the one place that only knows how MANY asks wait (Asks, with Agenda off). */
  readonly asks?: number;
  /** The ferrets those lines are about, so another place leaves out what it would say of the same ferret. */
  readonly about?: readonly string[];
}

export interface NeedsTotal {
  readonly count: number;
  /** At least one plugin has not answered yet. */
  readonly reading: boolean;
  /** What could not be checked ("sign-ins"), in the order it was said. */
  readonly failed: readonly string[];
}

type Say = (id: string, answer: NeedsAnswer | null) => void;

const NOBODY: ReadonlyMap<string, NeedsAnswer> = new Map();
const NOTHING: NeedsTotal = { count: 0, reading: false, failed: [] };
const SayContext = createContext<Say | undefined>(undefined);
const TotalContext = createContext<NeedsTotal>(NOTHING);
const AnswersContext = createContext<ReadonlyMap<string, NeedsAnswer>>(NOBODY);

/**
 * The sum of what was said. `expected` is who SHOULD speak (the panels the page places, by `<plugin>.<panel>`): one that has said
 * nothing counts as what the page knows about it, still reading or not drawable, so silence is never read as "nothing".
 */
export function totalOf(
  answers: ReadonlyMap<string, NeedsAnswer>,
  expected: ReadonlyMap<string, NeedsAnswer> = NOBODY,
): NeedsTotal {
  let count = 0;
  let reading = false;
  const failed: string[] = [];
  for (const answer of new Map([...expected, ...answers]).values()) {
    if (answer === undefined) reading = true;
    else if (typeof answer === 'number') count += answer;
    else {
      count += answer.drawn ?? 0;
      if (answer.reading === true) reading = true;
      if (answer.failed !== undefined && !failed.includes(answer.failed)) failed.push(answer.failed);
    }
  }
  return { count, reading, failed };
}

export function NeedsBoard({
  expected = NOBODY,
  children,
}: {
  /** Who should speak here; the page knows it from its own places. */
  readonly expected?: ReadonlyMap<string, NeedsAnswer>;
  readonly children: ReactNode;
}) {
  const [answers, setAnswers] = useState<ReadonlyMap<string, NeedsAnswer>>(() => new Map());
  const say = useMemo<Say>(
    () => (id, answer) =>
      setAnswers(held => {
        const next = new Map(held);
        if (answer === null) next.delete(id);
        else next.set(id, answer);
        return next;
      }),
    [],
  );
  const said = useMemo(() => new Map([...expected, ...answers]), [answers, expected]);
  const total = useMemo(() => totalOf(said), [said]);
  const [lines, setLines] = useState<readonly DrawnLine[]>([]);
  const [open, setOpen] = useState(false);
  const draw = useMemo<Fold['draw']>(
    () => line => {
      setLines(held => [...held, line]);
      return () => setLines(held => held.filter(each => each !== line));
    },
    [],
  );
  const fold = useMemo<Fold>(
    () => ({ draw, folded: foldedLines(lines), open, toggle: () => setOpen(was => !was) }),
    [draw, lines, open],
  );
  return (
    <SayContext.Provider value={say}>
      <TotalContext.Provider value={total}>
        <AnswersContext.Provider value={said}>
          <FoldContext.Provider value={fold}>{children}</FoldContext.Provider>
        </AnswersContext.Provider>
      </TotalContext.Provider>
    </SayContext.Provider>
  );
}

/** A plugin's word on its own lines. Outside the page (a suite, another surface) nobody counts and nothing happens. */
export function useNeeds(id: string, answer: NeedsAnswer): void {
  const say = useContext(SayContext);
  const plain = typeof answer !== 'object';
  const { failed, reading, asks, drawn, about } = typeof answer === 'object' ? answer : { drawn: answer };
  // One string, so a new array with the same ferrets is not a new word.
  const ferrets = about === undefined || about.length === 0 ? undefined : about.join(' ');
  useEffect(() => {
    if (say === undefined) return undefined;
    say(
      id,
      plain
        ? drawn
        : {
            ...(failed === undefined ? {} : { failed }),
            ...(reading === undefined ? {} : { reading }),
            ...(drawn === undefined ? {} : { drawn }),
            ...(asks === undefined ? {} : { asks }),
            ...(ferrets === undefined ? {} : { about: ferrets.split(' ') }),
          },
    );
    return () => say(id, null);
  }, [say, id, plain, drawn, failed, reading, asks, ferrets]);
}

/** What every OTHER place has said so far (`<plugin>.<panel>`), for a place whose own line depends on it. A place never waits for itself. */
export const useNeedsAnswers = (): ReadonlyMap<string, NeedsAnswer> => useContext(AnswersContext);

export const useNeedsTotal = (): NeedsTotal => useContext(TotalContext);

/** A line's own place in the fold. Outside the page nothing folds. */
export function useNeedLine(
  tone: NeedTone,
  keep: boolean,
): { readonly ref: RefObject<HTMLDivElement | null>; readonly hidden: boolean } {
  const ref = useRef<HTMLDivElement>(null);
  const fold = useContext(FoldContext);
  const draw = fold?.draw;
  // Before the paint, so a line is never seen and then taken away.
  useLayoutEffect(() => {
    const node = ref.current;
    return draw === undefined || node === null ? undefined : draw({ node, tone, keep });
  }, [draw, tone, keep]);
  const hidden = fold !== undefined && !fold.open && ref.current !== null && fold.folded.has(ref.current);
  return { ref, hidden };
}

/** What the button at the end of "Needs you" says and does; `undefined` when every line fits. */
export function useNeedsFold():
  | { readonly more: number; readonly open: boolean; readonly toggle: () => void }
  | undefined {
  const fold = useContext(FoldContext);
  if (fold === undefined || fold.folded.size === 0) return undefined;
  return { more: fold.folded.size, open: fold.open, toggle: fold.toggle };
}
