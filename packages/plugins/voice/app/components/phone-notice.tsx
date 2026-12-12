/**
 * THE ONE SMALL LINE ABOVE THE COMPOSER WHILE VOICE MODE RUNS ON THIS PHONE'S OWN SPEECH (owner, round 7b: "make this cleaner and
 * dismiss-able"). It was two big stacked banners, the reason ("Slow connection: using this phone's speech") and the vendor
 * disclosure ("Your browser's speech is active: your browser sends what you say to its vendor's servers to transcribe it").
 * Now it is one line, an icon and a few words ("Browser speech · slow link"), with:
 *
 *   - an (i) that opens BOTH sentences in full (the reason and, when the browser's speech listens, the vendor disclosure),
 *     so nothing was dropped, only folded away;
 *   - a × that dismisses the line for this visit. Dismissing it while the browser's speech listens is also remembered on this
 *     device (`browser-speech-note.ts`) until the engine changes: the line then comes back with the reason alone, in the
 *     engine's plain name, and the (i) still opens the full disclosure.
 *
 * The full sentences are in the page whether or not the (i) is open (hidden, not removed), and the Stop button's tooltip and
 * announcement carry them too (`voice-mode-phone.tsx`), so a person who dismissed the line can still read where the audio goes.
 */
import { Info, Smartphone, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { browserNoteDismissed, dismissBrowserNote } from '../lib/voice-mode/browser-speech-note.ts';
import { Button } from '../shell-voice.ts';

/** The few words for why voice mode is on the phone (the full sentence is in the (i)). */
export function reasonOf(banner: string): string {
  if (banner === '') return '';
  if (banner.startsWith('Slow connection')) return 'slow link';
  if (banner.startsWith('You chose to keep audio')) return 'kept on this phone';
  if (banner.includes('has no speech installed')) return 'machine has no speech';
  return 'machine not reachable';
}

export interface PhoneNoticeProps {
  /** The full reason sentence (what the two big banners said first); empty when there is none. */
  readonly banner: string;
  /** The full disclosure, present only while the browser's own speech is what listens. */
  readonly vendor: string | null;
  /** The engine that listens, for remembering which one a dismissal was for. */
  readonly engine: string | null;
  readonly machine: string;
}

export function PhoneNotice({ banner, vendor, engine, machine }: PhoneNoticeProps) {
  const [visitDismissed, setVisitDismissed] = useState(false);
  const [open, setOpen] = useState(false);
  const [remembered, setRemembered] = useState(() => vendor !== null && browserNoteDismissed(engine));
  // The engine is no longer the browser's: any record of a dismissal for it is let go, so a return to it shows the line again.
  useEffect(() => {
    if (vendor === null) browserNoteDismissed(engine);
  }, [vendor, engine]);
  const showsDisclosure = vendor !== null && !remembered;
  const reason = reasonOf(banner);
  const label = [vendor === null || remembered ? 'Phone speech' : 'Browser speech', reason]
    .filter(part => part !== '')
    .join(' · ');
  const worth = banner !== '' || showsDisclosure;
  return (
    <>
      {visitDismissed || !worth ? null : (
        <div className="fy-voice-line" data-engine="phone" data-machine={machine} data-voice-mode-line="" role="status">
          <Smartphone aria-hidden="true" className="fy-voice-line__icon" size={16} />
          <span className="fy-voice-line__label" data-voice-mode-line-label="">
            {label}
          </span>
          <Button
            aria-controls="fy-voice-line-note"
            aria-expanded={open}
            aria-label="Why this phone's speech is used, and where it goes"
            className="fy-voice-line__button"
            data-voice-mode-line-info=""
            onClick={() => setOpen(current => !current)}
            size="sm"
            title="Details"
            type="button"
            variant="ghost"
          >
            <Info aria-hidden="true" size={16} />
          </Button>
          <Button
            aria-label="Dismiss"
            className="fy-voice-line__button"
            data-voice-mode-line-dismiss=""
            onClick={() => {
              setVisitDismissed(true);
              if (vendor !== null && engine !== null) {
                dismissBrowserNote(engine);
                setRemembered(true);
              }
            }}
            size="sm"
            title="Dismiss"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" size={16} />
          </Button>
        </div>
      )}
      {/* The whole of both sentences: folded away, never dropped. */}
      <div
        className="fy-voice-line__note"
        data-voice-mode-note=""
        hidden={visitDismissed || !worth || !open}
        id="fy-voice-line-note"
      >
        <p data-voice-mode-banner="">{banner}</p>
        {vendor === null ? null : <p data-voice-mode-browser-note="">{vendor}</p>}
      </div>
    </>
  );
}
