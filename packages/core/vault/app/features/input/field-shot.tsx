/**
 * THE PICTURE OF THE PAGE, with a box on each field the values go into (docs/input-requests.md, "The agenda card").
 *
 * The daemon took the picture before anything was typed and holds it in memory for the owner's card; this reads it once
 * for this request while the card is on screen. The picture and the boxes are the BROWSER's, never the ferret's: the
 * owner sees where the value lands. A picture that cannot be read (or is not valid) is not drawn, and the facts above
 * still say what is there.
 *
 * IT COMES AS A LOW STRIP AT THE FIELDS, whole on a press: the box one types into must be in sight when the card opens, and the picture is what gives way,
 * never a warning. The strip is as wide as the card, so what lies over a field shows in it too.
 *
 * THE BYTES LIVE IN THIS COMPONENT'S STATE ONLY: no cache, storage, URL, log or slot prop, and they are dropped when the
 * card goes away or moves to another request.
 */
import { useEffect, useState } from 'react';
import { useStillReading } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import type { InputRequest, InputShot } from '../../../contract/index.ts';
import { readInputShot } from '../../lib/input-api.ts';
import { type ShotBox, shotBoxes } from '../../lib/field-shot.ts';
import type { InputCardField } from '../../lib/input-card.ts';
import type { VaultClient } from '../../shell.tsx';

/** How high the strip is: less on a low screen. */
const STRIP = 'clamp(3.5rem, 14dvh, 8rem)';
/** A picture that does not come must not hold up the answer for longer than this. */
const READ_MS = 4_000;

/** Moves the picture under its strip so that the fields stand in the middle of it, and never past an end of the picture. */
function stripShift(boxes: readonly ShotBox[]): string {
  if (boxes.length === 0) return 'none';
  const top = Math.min(...boxes.map(box => box.top));
  const bottom = Math.max(...boxes.map(box => box.top + box.height));
  return `translateY(min(0px, max(calc(${STRIP} - 100%), calc(${STRIP} / 2 - ${String((top + bottom) / 2)}%))))`;
}

export function FieldShot({
  client,
  request,
  fields,
  whole: startsWhole = false,
}: {
  /** The person asked for the picture: all of it, and no strip. */
  readonly whole?: boolean;
  readonly client: VaultClient;
  readonly request: InputRequest;
  readonly fields: readonly InputCardField[];
}) {
  const [shot, setShot] = useState<InputShot | null>(null);
  const [whole, setWhole] = useState(startsWhole);
  // The strip pushes the box down when it comes: until then the end of the card is not its end.
  const [reads, setReads] = useState(true);
  useStillReading(reads);
  const { id, sessionId, observedDigest } = request;
  // One read per request id AND observed digest: a refresh with the same facts does not read again, but a rebind (same
  // id, new picture, new facts, new digest) clears the old picture and reads the new one, so the boxes never sit on a
  // stale picture.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `observedDigest` is the re-read trigger; the effect does not read it
  useEffect(() => {
    let live = true;
    setShot(null);
    setReads(true);
    const tooLong = setTimeout(() => setReads(false), READ_MS);
    readInputShot(client, { id, sessionId })
      .then(found => {
        if (live) setShot(found);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setReads(false);
      });
    return () => {
      live = false;
      clearTimeout(tooLong);
      setShot(null);
    };
  }, [client, id, sessionId, observedDigest]);
  const frame = 'relative w-full min-w-0 shrink-0 overflow-hidden rounded-control border border-border';
  // Its room stands while it is read, the first time and again: the box under it must not jump away from a finger.
  if (shot === null)
    return reads ? (
      <div aria-hidden="true" className={frame} data-input-shot-size="reading" style={{ height: STRIP }} />
    ) : null;
  const boxes = shotBoxes(request, fields, shot);
  const picture = (
    <figure
      className="relative m-0 min-w-0"
      data-input-shot=""
      style={whole ? undefined : { transform: stripShift(boxes) }}
    >
      <img
        alt="The page where the values go, before anything was typed"
        className="block h-auto w-full"
        src={`data:image/png;base64,${shot.pngBase64}`}
      />
      {boxes.map(box => (
        <span
          aria-hidden="true"
          className="absolute rounded-control outline outline-2 outline-accent"
          data-input-shot-box={box.key}
          key={box.key}
          style={{ left: `${box.left}%`, top: `${box.top}%`, width: `${box.width}%`, height: `${box.height}%` }}
        />
      ))}
    </figure>
  );
  if (startsWhole) return <div className={frame}>{picture}</div>;
  return (
    <div
      className={frame}
      data-input-shot-size={whole ? 'whole' : 'strip'}
      style={whole ? undefined : { maxHeight: STRIP }}
    >
      {picture}
      {/* All of the picture is the button: a finger need not find the word in its corner. */}
      <button
        aria-expanded={whole}
        aria-label={whole ? 'Show less of the page' : 'Show the whole page'}
        className="absolute inset-0 flex cursor-pointer items-end justify-end border-0 bg-transparent p-1"
        onClick={() => setWhole(now => !now)}
        type="button"
      >
        <span className="rounded-control border border-border bg-surface px-2 text-meta text-fg">
          {whole ? 'Show less' : 'Show all'}
        </span>
      </button>
    </div>
  );
}

/**
 * THE SAME PICTURE, FOLDED AWAY (the code card): nothing is read until the owner taps "Show page", so the card is the
 * number pad and nothing else. Folding it again drops the bytes, like leaving the card does.
 */
export function FoldedFieldShot(props: {
  readonly client: VaultClient;
  readonly request: InputRequest;
  readonly fields: readonly InputCardField[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        aria-expanded={open}
        className="min-h-[44px] flex-1 justify-center"
        data-input-show-page=""
        onClick={() => setOpen(current => !current)}
        type="button"
      >
        {open ? 'Hide page' : 'Show page'}
      </Button>
      {open ? <FieldShot {...props} whole /> : null}
    </>
  );
}
