import { type PictureType, readPicture } from '@ferretry/std';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '../ui/primitives.tsx';
import { Loading } from '../ui/loading.tsx';
import { useNear } from './drawn.ts';
import { VisibleRuns, writtenOut } from './visible-text.tsx';

/** One side of a changed picture as its reader got it: the file's bytes, or why there are none. */
export type PictureAnswer =
  | { readonly kind: 'picture'; readonly base64: string }
  | { readonly kind: 'absent' | 'unreadable' | 'too_large' | 'too_large_to_draw' };
export type PictureSide = 'old' | 'new';

type NoPicture = Exclude<PictureAnswer['kind'], 'picture'>;
type Drawn = { readonly blob: Blob; readonly type: PictureType; readonly width?: number; readonly height?: number };
type State =
  | { readonly at: 'loading' }
  | { readonly at: 'drawn'; readonly drawn: Drawn }
  | { readonly at: 'said'; readonly why: NoPicture }
  | { readonly at: 'failed'; readonly message: string };

/** What stands where no picture can: the file's own name goes before it. */
const WHY: Readonly<Record<NoPicture, string>> = {
  unreadable: 'is not a picture that can be shown here.',
  too_large: 'is too large to show here.',
  too_large_to_draw: 'is too large to draw.',
  absent: 'is not there.',
};
const LABEL: Readonly<Record<PictureSide, string>> = { old: 'Before', new: 'After' };

/** The bytes looked at again on this side, whoever sent them: what they are and how large they would be is known before a browser draws them. */
function look(answer: PictureAnswer): State {
  if (answer.kind !== 'picture') return { at: 'said', why: answer.kind };
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(answer.base64), letter => letter.charCodeAt(0));
  } catch {
    return { at: 'said', why: 'unreadable' };
  }
  const read = readPicture(bytes);
  if (read.kind !== 'picture') return { at: 'said', why: read.kind === 'unknown' ? 'unreadable' : read.kind };
  const { kind: _, ...size } = read;
  return { at: 'drawn', drawn: { blob: new Blob([bytes], { type: read.type }), ...size } };
}

/**
 * The picture itself: ALWAYS an image element over an address of this page, given back when it goes. An SVG drawn so runs no script, loads nothing
 * from anywhere and is no part of the page.
 */
function Drawing({
  drawn,
  label,
  onBroken,
}: {
  readonly drawn: Drawn;
  readonly label: string;
  readonly onBroken: () => void;
}) {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    const made = URL.createObjectURL(drawn.blob);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [drawn]);
  return url === undefined ? null : (
    <img
      alt={label}
      className="fy-diff-picture"
      decoding="async"
      height={drawn.height}
      onError={onBroken}
      src={url}
      width={drawn.width}
    />
  );
}

function Side({
  path,
  side,
  read,
  near,
  foot,
}: {
  readonly path: string;
  readonly side: PictureSide;
  readonly read: (side: PictureSide) => Promise<PictureAnswer>;
  readonly near: boolean;
  readonly foot: ReactNode;
}) {
  const [state, setState] = useState<State>({ at: 'loading' });
  const [again, setAgain] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is a press on Try again
  useEffect(() => {
    if (!near) return undefined;
    let live = true;
    setState({ at: 'loading' });
    read(side).then(
      answer => {
        if (live) setState(look(answer));
      },
      (cause: unknown) => {
        const message = cause instanceof Error && cause.message !== '' ? cause.message : 'nobody answered';
        if (live) setState({ at: 'failed', message });
      },
    );
    return () => {
      live = false;
    };
  }, [near, read, side, again]);
  const name = LABEL[side];
  return (
    <section aria-label={name} className="grid min-w-0 content-start gap-1 px-3 py-2" data-picture-side={side}>
      <h4 className="m-0 text-meta font-normal text-faint">
        {name}
        {state.at === 'drawn' && state.drawn.width !== undefined && state.drawn.height !== undefined
          ? ` · ${String(state.drawn.width)} × ${String(state.drawn.height)}`
          : ''}
      </h4>
      {state.at === 'loading' ? (
        // Its place is kept from the start, so the files below are not all "near" at once; what is not read yet does not say it loads.
        <div className="grid min-h-48 content-center">
          {near ? <Loading kind="page" label="Loading the picture…" /> : null}
        </div>
      ) : state.at === 'drawn' ? (
        <Drawing
          drawn={state.drawn}
          label={`${name}: ${writtenOut(path)}`}
          onBroken={() => setState({ at: 'said', why: 'unreadable' })}
        />
      ) : (
        <p
          className="m-0 text-meta text-muted"
          data-picture-notice={state.at === 'said' ? state.why : 'failed'}
          role="status"
        >
          <bdi>
            <VisibleRuns text={path} />
          </bdi>{' '}
          {state.at === 'said' ? WHY[state.why] : `could not be read: ${state.message}`}{' '}
          {state.at === 'failed' ? (
            <Button onClick={() => setAgain(value => value + 1)} size="sm">
              Try again
            </Button>
          ) : (
            foot
          )}
        </p>
      )}
    </section>
  );
}

/**
 * A changed PICTURE, before and after beside each other (one under the other where there is no room, the new one first), read only when it comes
 * near the screen. `before` and `after` are the names it had on each side; one it has none on is left out.
 */
export function PictureSides({
  before,
  after,
  read,
  split,
  foot = null,
}: {
  readonly before: string | undefined;
  readonly after: string | undefined;
  /** Must be the same function while the change is the same: a new one reads again. */
  readonly read: (side: PictureSide) => Promise<PictureAnswer>;
  readonly split: boolean;
  /** Stands after a sentence that says why there is no picture (a way to see the file elsewhere). */
  readonly foot?: ReactNode;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const near = useNear(box);
  const one = (side: PictureSide, path: string | undefined) =>
    path === undefined ? null : <Side foot={foot} key={side} near={near} path={path} read={read} side={side} />;
  const beside = split && before !== undefined && after !== undefined;
  const [old, now] = [one('old', before), one('new', after)];
  return (
    <div
      className={beside ? 'grid grid-cols-2 divide-x divide-border-soft' : 'grid divide-y divide-border-soft'}
      data-picture-diff={beside ? 'split' : 'stacked'}
      ref={box}
    >
      {beside ? [old, now] : [now, old]}
    </div>
  );
}
