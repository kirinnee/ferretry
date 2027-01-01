/**
 * ONE PAGE OF A DESIGN, OR ANOTHER TEXT SOMEBODY SAYS YES TO, AS IT IS DRAWN (`contract/work/page-parts.ts` says what is a drawing or a picture): its text letter for letter, looked at once it stands
 * there; a part of Durian Markdown by the reader that draws every text (`WorkProse`), with its source behind one small sign in its corner; a picture of this version as an
 * `<img>` and nothing else; a picture that is a file of the ferret's by that same reader, with its words and its address under it.
 *
 * A yes waits for the text and for the pictures. It does not wait for a source: whoever wants to read what a drawing was made of opens it. Over a picture whose
 * file may hold words the picture does not show, one line says so while the version waits, and opens them.
 */
import { DRAWING_PLACE_ATTRIBUTE, type LiveOnPage, type ProseTerm, ShownWhole, WorkProse } from '@ferretry/app';
import { everySignSeen } from '@ferretry/std';
import { Code2 } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type DesignPicture, letterForLetter, longerThanAny, pageParts } from '../../../contract/index.ts';
import type { PagePictures, PictureRead } from '../../hooks/use-page-pictures.ts';
import { svgHoldsWords } from '../../lib/svg-words.ts';
import { BESIDE, WholeText } from '../whole-text.tsx';

export interface PageStands {
  readonly whole: boolean;
  /** The pictures of this page that could not be read, by their paths. */
  readonly missing: readonly string[];
  /** The pictures of this page that were read and are no pictures: only their ferret can mend that. */
  readonly broken: readonly string[];
}

type Told = (stands: boolean) => void;

/** Said over the folded source of a picture. "May": what is not surely a shape counts as words, and a label one can read in the picture is among them (`svg-words.ts`). */
const HIDDEN_WORDS = 'This picture may hold words it does not show.';

const linesOf = (count: number): string => `Source, ${String(count)} ${count === 1 ? 'line' : 'lines'}`;

/** Who a piece of the text is for, when it is for one reader only. */
const FOR = { human: 'For people only', llm: 'For an agent only' } as const;

/** What stands behind a drawing, letter for letter: one small sign in the corner of the drawing, which takes no line of its own, and the text under it once somebody asks. */
function Source({
  written,
  plain,
  lines,
  open = false,
  says,
  docKey,
  onStands,
}: {
  readonly written: string;
  readonly plain: string;
  readonly lines: number;
  /** It stands open and cannot be folded. Not said: it is folded. */
  readonly open?: boolean;
  /** One line in sight over the fold, which opens it too. */
  readonly says?: string | undefined;
  readonly docKey: string;
  /** Told whether it stands there whole. */
  readonly onStands?: Told;
}): ReactNode {
  const [asked, setAsked] = useState(false);
  const id = useId();
  const shown = open || asked;
  return (
    <div className="fy-page-source" data-source={open ? 'open' : asked ? 'asked' : 'folded'}>
      {open ? (
        <p className="fy-page-source__name" data-not-words="">
          {linesOf(lines)}
        </p>
      ) : (
        <button
          aria-controls={shown ? id : undefined}
          aria-expanded={shown}
          aria-label={linesOf(lines)}
          className="fy-page-source__sign"
          data-not-words=""
          onClick={() => setAsked(!asked)}
          title={linesOf(lines)}
          type="button"
        >
          <Code2 aria-hidden="true" size={14} />
        </button>
      )}
      {open || says === undefined ? null : (
        <button
          aria-controls={shown ? id : undefined}
          aria-expanded={shown}
          className="fy-page-source__says"
          data-not-words=""
          onClick={() => setAsked(!asked)}
          type="button"
        >
          {says}
        </button>
      )}
      {shown ? (
        <div className="fy-page-source__text" id={id}>
          <ShownWhole onShown={onStands} plain={everySignSeen(plain)} written={written}>
            <WorkProse by="ferret" className="fy-seg" docKey={docKey} fileKey={`page:${docKey}`} text={written} />
          </ShownWhole>
        </div>
      ) : null}
    </div>
  );
}

const sizeOf = (bytes: number): string =>
  bytes < 1024 ? `${String(bytes)} bytes` : `${String(Math.round(bytes / 1024))} KB`;

/** The text of an SVG file, when that is what it is. */
const svgText = (read: PictureRead | undefined): string | undefined =>
  read === undefined || 'why' in read || read.type !== 'svg'
    ? undefined
    : new TextDecoder().decode(Uint8Array.from(atob(read.base64), sign => sign.charCodeAt(0)));

const MIME = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
} as const;

/** What the text says of a picture and where it is, always in sight: the picture itself does not show it. */
function PictureName({ words, path }: { readonly words: string; readonly path: string }): ReactNode {
  return (
    <figcaption className="fy-page-picture__name">
      {words === '' ? null : `${everySignSeen(words)} `}
      <span className="fy-page-picture__path">{everySignSeen(path)}</span>
    </figcaption>
  );
}

function Picture({
  picture,
  words,
  pictures,
  waits,
  docKey,
  onStands,
  onBroken,
}: {
  readonly picture: DesignPicture;
  readonly words: string;
  readonly pictures: PagePictures;
  readonly waits: boolean;
  readonly docKey: string;
  readonly onStands: Told;
  /** It is no picture a page can draw, and nothing else shows what it holds. */
  readonly onBroken: Told;
}): ReactNode {
  const place = useRef<HTMLElement>(null);
  const read = pictures.read(picture.sha);
  const { want } = pictures;
  const here = read !== undefined;
  useEffect(() => {
    if (here || place.current === null) return undefined;
    return want(picture.sha, place.current);
  }, [here, want, picture.sha]);
  const [drawn, setDrawn] = useState<'no' | 'yes' | 'never'>('no');
  const file = useMemo(() => svgText(read), [read]);
  // An SVG file that cannot be drawn is read as its text instead.
  const open = waits && file !== undefined && drawn === 'never';
  const hides = useMemo(() => waits && file !== undefined && svgHoldsWords(file), [waits, file]);
  const source = useMemo(() => {
    if (file === undefined) return undefined;
    const mark = longerThanAny(file);
    return { written: letterForLetter(`${mark}\n${file}\n${mark}`), lines: file.trimEnd().split(/\r\n|\r|\n/u).length };
  }, [file]);
  const [sourced, setSourced] = useState(false);
  // Nobody says yes to a picture they did not see: it is drawn, or its whole text stands there.
  const stands = open ? sourced : drawn === 'yes';
  const broken = drawn === 'never' && file === undefined;
  const tell = useRef({ onStands, onBroken });
  tell.current = { onStands, onBroken };
  useEffect(() => {
    tell.current.onStands(stands);
    tell.current.onBroken(broken);
  }, [stands, broken]);
  return (
    <figure className="fy-page-picture" data-page-picture={picture.path} ref={place}>
      {read === undefined ? (
        <p className="fy-board-detail__quiet" role="status">
          Reading the picture…
        </p>
      ) : 'why' in read ? (
        <div role="alert">
          <p className="fy-board-detail__quiet">This picture could not be read: {read.why}</p>
          <button className="kt-btn" onClick={pictures.retry} type="button">
            Try again
          </button>
        </div>
      ) : drawn === 'never' ? (
        <p className="fy-board-detail__quiet" role="status">
          This picture cannot be drawn ({sizeOf(picture.bytes)}).
        </p>
      ) : (
        <img
          alt={everySignSeen(words)}
          onError={() => setDrawn('never')}
          onLoad={() => setDrawn('yes')}
          src={`data:${MIME[read.type]};base64,${read.base64}`}
        />
      )}
      <PictureName path={picture.path} words={words} />
      {source === undefined || file === undefined ? null : (
        <Source
          docKey={`${docKey}:source`}
          lines={source.lines}
          onStands={setSourced}
          open={open}
          plain={file}
          says={hides ? HIDDEN_WORDS : undefined}
          written={source.written}
        />
      )}
    </figure>
  );
}

export const marked =
  (part: number, is: boolean) =>
  (before: ReadonlySet<number>): ReadonlySet<number> => {
    if (before.has(part) === is) return before;
    const after = new Set(before);
    if (is) after.add(part);
    else after.delete(part);
    return after;
  };
/** A yes does not wait for these: a source stands beside a drawing, the words and the address under a file, and the others are marks. */
const NOT_LOOKED_AT: ReadonlySet<string> = new Set(['drawing', 'file', 'for', 'end']);
const linesIn = (text: string): readonly string[] => (text === '' ? [] : text.split('\n'));

export function PageBody({
  markdown,
  live,
  pictures,
  waits,
  docKey,
  terms,
  onStands,
}: {
  readonly markdown: string;
  readonly live: LiveOnPage;
  /** The pictures of this version; undefined: the text has none of its own, and a picture in it is a file of the ferret's. */
  readonly pictures: PagePictures | undefined;
  /** The version waits for the owner's yes. */
  readonly waits: boolean;
  readonly docKey: string;
  readonly terms?: readonly ProseTerm[] | undefined;
  readonly onStands: (stands: PageStands) => void;
}): ReactNode {
  const parts = useMemo(
    () => pageParts(markdown, live.written === undefined ? {} : { link: live.written }, pictures?.pictures),
    [markdown, live, pictures?.pictures],
  );
  const [standing, setStanding] = useState<ReadonlySet<number>>(new Set());
  const [undrawn, setUndrawn] = useState<ReadonlySet<number>>(new Set());
  const told = useCallback((part: number, stands: boolean): void => setStanding(marked(part, stands)), []);
  const toldBroken = useCallback((part: number, broken: boolean): void => setUndrawn(marked(part, broken)), []);
  const whole = parts.every((part, at) => standing.has(at) || NOT_LOOKED_AT.has(part.kind));
  const missing = parts
    .flatMap(part => {
      if (part.kind !== 'picture') return [];
      const read = pictures?.read(part.picture.sha);
      return read !== undefined && 'why' in read ? [part.picture.path] : [];
    })
    .join('\n');
  const broken = parts
    .flatMap((part, at) => (part.kind === 'picture' && undrawn.has(at) ? [part.picture.path] : []))
    .join('\n');
  const tell = useRef(onStands);
  tell.current = onStands;
  useEffect(() => {
    tell.current({ whole, missing: linesIn(missing), broken: linesIn(broken) });
  }, [whole, missing, broken]);
  const sentence = useMemo(() => ({ ...live, ...BESIDE, sourced: true }), [live]);
  const drawn = parts.map((part, at) => {
    const key = at === 0 ? docKey : `${docKey}#${String(at)}`;
    const onPart: Told = stands => told(at, stands);
    if (part.kind === 'picture' && pictures !== undefined)
      return (
        <Picture
          docKey={key}
          key={key}
          onBroken={broken => toldBroken(at, broken)}
          onStands={onPart}
          picture={part.picture}
          pictures={pictures}
          waits={waits}
          words={part.words}
        />
      );
    if (part.kind === 'text')
      return (
        <WholeText
          docKey={key}
          key={key}
          live={live}
          onShown={onPart}
          plain={part.plain}
          terms={terms}
          written={part.written}
        >
          <WorkProse
            by="ferret"
            className="fy-seg"
            docKey={key}
            fileKey={`page:${key}`}
            text={part.written}
            {...(terms === undefined ? {} : { terms })}
          />
        </WholeText>
      );
    if (part.kind === 'file')
      return (
        <figure
          className="fy-page-picture"
          data-page-file={part.address}
          key={key}
          {...{ [DRAWING_PLACE_ATTRIBUTE]: '' }}
        >
          <WorkProse by="ferret" className="fy-seg" docKey={key} fileKey={`page:${key}`} text={part.block} />
          <PictureName path={part.address} words={part.words} />
        </figure>
      );
    if (part.kind === 'sentence')
      return (
        <div className="fy-page-drawing fy-page-sentence" key={key} {...{ [DRAWING_PLACE_ATTRIBUTE]: '' }}>
          <ShownWhole live={sentence} onShown={onPart} plain={everySignSeen(part.plain)} written={part.written}>
            <WorkProse
              by="ferret"
              className="fy-seg"
              docKey={key}
              fileKey={`page:${key}`}
              text={part.written}
              {...(terms === undefined ? {} : { terms })}
            />
          </ShownWhole>
          <Source docKey={`${key}:source`} lines={part.lines} plain={part.plain} written={part.source} />
        </div>
      );
    if (part.kind !== 'drawing') return null;
    return (
      <div className="fy-page-drawing" key={key} {...{ [DRAWING_PLACE_ATTRIBUTE]: '' }}>
        <WorkProse by="ferret" className="fy-seg" docKey={key} fileKey={`page:${key}`} text={part.block} />
        <Source docKey={`${key}:source`} lines={part.lines} plain={part.plain} written={part.source} />
      </div>
    );
  });
  const out: ReactNode[] = [];
  for (let at = 0; at < parts.length; at += 1) {
    const part = parts[at];
    if (part?.kind !== 'for') {
      out.push(drawn[at]);
      continue;
    }
    const end = parts.findIndex((each, index) => index > at && each.kind === 'end');
    out.push(
      <section className="fy-page-for" data-page-for={part.reader} key={`${docKey}#${String(at)}`}>
        <p className="fy-page-for__name" data-not-words="">
          {FOR[part.reader]} <code>{part.line}</code>
        </p>
        {drawn.slice(at + 1, end)}
      </section>,
    );
    at = end;
  }
  return out;
}
