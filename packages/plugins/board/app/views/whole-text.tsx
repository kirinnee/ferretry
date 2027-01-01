/**
 * A TEXT LETTER FOR LETTER, LOOKED AT WHERE IT STANDS, as every view of the board draws one with a yes beside it. It is drawn as one page. Where that
 * page would show less than the text says, the text is taken apart at its empty lines (`textPieces`) and each piece is drawn and looked at alone: the
 * one that shows less stands there as plain code, and all the others stay a page. A yes waits for every one of them.
 */
import { type LiveOnPage, type ProseTerm, ShownWhole, WorkProse } from '@ferretry/app';
import { everySignSeen } from '@ferretry/std';
import { memo, type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { textPieces } from '../../contract/index.ts';

type Told = (whole: boolean) => void;

/** What every approved text draws with nothing hidden: an outside link with its address behind it, and the box of a task. */
export const BESIDE: LiveOnPage = { beside: true };

interface Drawn {
  readonly live?: LiveOnPage | undefined;
  readonly docKey: string;
  readonly terms?: readonly ProseTerm[] | undefined;
  readonly onShown?: Told | undefined;
}

const Piece = memo(function Piece({
  written,
  plain,
  at,
  live,
  docKey,
  terms,
  tell,
}: Omit<Drawn, 'onShown'> & {
  readonly written: string;
  readonly plain: string;
  readonly at: number;
  readonly tell: (at: number, whole: boolean) => void;
}): ReactNode {
  const key = `${docKey}~${String(at)}`;
  return (
    <ShownWhole live={live ?? BESIDE} onShown={whole => tell(at, whole)} plain={everySignSeen(plain)} written={written}>
      <WorkProse
        by="ferret"
        className="fy-seg"
        docKey={key}
        fileKey={`page:${key}`}
        text={written}
        {...(terms === undefined ? {} : { terms })}
      />
    </ShownWhole>
  );
});

function Pieces({ text, live, docKey, terms, onShown }: Drawn & { readonly text: string }): ReactNode {
  const pieces = useMemo(
    () => textPieces(text, { beside: true, ...(live?.written === undefined ? {} : { link: live.written }) }),
    [text, live?.written],
  );
  const [standing, setStanding] = useState<ReadonlySet<number>>(new Set());
  const tell = useCallback(
    (at: number, whole: boolean): void =>
      setStanding(before => {
        if (before.has(at) === whole) return before;
        const after = new Set(before);
        if (whole) after.add(at);
        else after.delete(at);
        return after;
      }),
    [],
  );
  const whole = pieces.every((_, at) => standing.has(at));
  const told = useRef(onShown);
  told.current = onShown;
  useLayoutEffect(() => {
    told.current?.(whole);
  }, [whole]);
  return pieces.map((piece, at) => (
    <Piece
      at={at}
      docKey={docKey}
      // biome-ignore lint/suspicious/noArrayIndexKey: a piece is its place in the text
      key={at}
      live={live}
      plain={piece.plain}
      tell={tell}
      terms={terms}
      written={piece.written}
    />
  ));
}

/** `plain` is the text as its author wrote it, `written` the same as it goes to the page (`beside` of `letterForLetter`), `children` the page drawn of it. */
export function WholeText({
  plain,
  written,
  live,
  docKey,
  terms,
  onShown,
  children,
}: Drawn & { readonly plain: string; readonly written: string; readonly children: ReactNode }): ReactNode {
  const shown = useMemo(() => ({ ...live, ...BESIDE }), [live]);
  return (
    <ShownWhole
      live={shown}
      onShown={onShown}
      pieces={<Pieces docKey={docKey} key={written} live={shown} onShown={onShown} terms={terms} text={plain} />}
      plain={everySignSeen(plain)}
      written={written}
    >
      {children}
    </ShownWhole>
  );
}
