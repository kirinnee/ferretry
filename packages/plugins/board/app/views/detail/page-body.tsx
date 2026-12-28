/**
 * ONE PAGE OF A DESIGN AS IT IS DRAWN (`lib/page-parts.ts` says what is a drawing or a picture): its text letter for letter, looked at once it stands
 * there; a drawing by the narrow door of a page (`illustrations`), with its source under it; a picture of this version as an `<img>` and nothing else.
 *
 * WHILE THE VERSION WAITS FOR A YES EVERY SOURCE STANDS OPEN. A drawing can hold what it does not show, and the ferret that builds reads the source. So
 * the yes waits until each source stands there whole, as it does for the text. When nobody is asked they are folded behind a button.
 */
import { type LiveOnPage, type ProseTerm, ShownWhole, WorkProse } from '@ferretry/app';
import { everySignSeen } from '@ferretry/std';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type DesignPicture, letterForLetter, longerThanAny } from '../../../contract/index.ts';
import type { PagePictures, PictureRead } from '../../hooks/use-page-pictures.ts';
import { pageParts } from '../../lib/page-parts.ts';
import { svgHoldsWords } from '../../lib/svg-words.ts';

export interface PageStands {
  readonly whole: boolean;
  /** The pictures of this page that could not be read, by their paths. */
  readonly missing: readonly string[];
}

type Told = (stands: boolean) => void;

const linesOf = (count: number): string => `Source, ${String(count)} ${count === 1 ? 'line' : 'lines'}`;

/** What stands behind a drawing, letter for letter. */
function Source({
  written,
  plain,
  lines,
  open,
  docKey,
  onStands,
}: {
  readonly written: string;
  readonly plain: string;
  readonly lines: number;
  /** It stands open and cannot be folded. */
  readonly open: boolean;
  readonly docKey: string;
  readonly onStands: Told;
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
          className="fy-page-source__name"
          data-not-words=""
          onClick={() => setAsked(!asked)}
          type="button"
        >
          {linesOf(lines)}
        </button>
      )}
      {shown ? (
        <div id={id}>
          <ShownWhole onShown={onStands} plain={everySignSeen(plain)} written={written}>
            <WorkProse className="fy-seg" docKey={docKey} fileKey={`page:${docKey}`} text={written} />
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

function Picture({
  picture,
  words,
  pictures,
  waits,
  docKey,
  onStands,
}: {
  readonly picture: DesignPicture;
  readonly words: string;
  readonly pictures: PagePictures;
  readonly waits: boolean;
  readonly docKey: string;
  readonly onStands: Told;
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
  const open = useMemo(() => waits && file !== undefined && svgHoldsWords(file), [waits, file]);
  const source = useMemo(() => {
    if (file === undefined) return undefined;
    const mark = longerThanAny(file);
    return { written: letterForLetter(`${mark}\n${file}\n${mark}`), lines: file.trimEnd().split(/\r\n|\r|\n/u).length };
  }, [file]);
  const [sourced, setSourced] = useState(false);
  const stands = drawn !== 'no' && (!open || sourced);
  const tell = useRef(onStands);
  tell.current = onStands;
  useEffect(() => {
    tell.current(stands);
  }, [stands]);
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
      <figcaption className="fy-page-picture__name">
        {words === '' ? null : `${everySignSeen(words)} `}
        <span className="fy-page-picture__path">{picture.path}</span>
      </figcaption>
      {source === undefined || file === undefined ? null : (
        <Source
          docKey={`${docKey}:source`}
          lines={source.lines}
          onStands={setSourced}
          open={open}
          plain={file}
          written={source.written}
        />
      )}
    </figure>
  );
}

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
  readonly pictures: PagePictures;
  /** The version waits for the owner's yes. */
  readonly waits: boolean;
  readonly docKey: string;
  readonly terms?: readonly ProseTerm[] | undefined;
  readonly onStands: (stands: PageStands) => void;
}): ReactNode {
  const parts = useMemo(
    () => pageParts(markdown, live.written === undefined ? {} : { link: live.written }, pictures.pictures),
    [markdown, live, pictures.pictures],
  );
  const [standing, setStanding] = useState<ReadonlySet<number>>(new Set());
  const told = useCallback(
    (part: number, stands: boolean): void =>
      setStanding(before => {
        if (before.has(part) === stands) return before;
        const after = new Set(before);
        if (stands) after.add(part);
        else after.delete(part);
        return after;
      }),
    [],
  );
  const whole = parts.every((part, at) => standing.has(at) || (part.kind === 'drawing' && !waits));
  const missing = parts
    .flatMap(part => {
      if (part.kind !== 'picture') return [];
      const read = pictures.read(part.picture.sha);
      return read !== undefined && 'why' in read ? [part.picture.path] : [];
    })
    .join('\n');
  const tell = useRef(onStands);
  tell.current = onStands;
  useEffect(() => {
    tell.current({ whole, missing: missing === '' ? [] : missing.split('\n') });
  }, [whole, missing]);
  return parts.map((part, at) => {
    const key = at === 0 ? docKey : `${docKey}#${String(at)}`;
    const onPart: Told = stands => told(at, stands);
    if (part.kind === 'picture')
      return (
        <Picture
          docKey={key}
          key={key}
          onStands={onPart}
          picture={part.picture}
          pictures={pictures}
          waits={waits}
          words={part.words}
        />
      );
    if (part.kind === 'text')
      return (
        <ShownWhole key={key} live={live} onShown={onPart} plain={everySignSeen(part.plain)} written={part.written}>
          <WorkProse
            className="fy-seg"
            docKey={key}
            fileKey={`page:${key}`}
            text={part.written}
            {...(terms === undefined ? {} : { terms })}
          />
        </ShownWhole>
      );
    return (
      <div className="fy-page-drawing" data-page-drawing="" key={key}>
        <WorkProse className="fy-seg" docKey={key} fileKey={`page:${key}`} illustrations text={part.block} />
        <Source
          docKey={`${key}:source`}
          lines={part.lines}
          onStands={onPart}
          open={waits}
          plain={part.plain}
          written={part.source}
        />
      </div>
    );
  });
}
