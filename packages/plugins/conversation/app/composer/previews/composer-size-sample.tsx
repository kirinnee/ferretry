/**
 * Size-of-the-box samples: the phone composer drawn the way each size lays it out, for the Size cards (`ChoiceSample`,
 * `@ferretry/app`). It is the REAL composer's markup and classes (`.fy-composer`, `.fy-composer-row`, `.fy-composer-dock`,
 * `.fy-composer-icon`, `.fy-composer-send`) with the attributes the composer stamps, so `chat.css` draws it and the sample cannot
 * drift from what the setting does. Spans stand in for the buttons: nothing in a sample is interactive.
 *
 * Compact is one row; Large is the text over the whole width with every key in a row under it.
 */

import { ChoiceSample, type ChoiceSampleSize } from '@ferretry/app';
import { ArrowUp, Mic, Plus } from 'lucide-react';
import type { ComposerSize } from '../composer-size.ts';
import './previews.css';

/** The shape every size sample is drawn in (a phone-width composer, the taller size fitting with room). */
const SIZE_SAMPLE_SIZE: ChoiceSampleSize = { width: 300, height: 120 };

/** One phone composer with an empty box, in the given size. */
function MiniComposer({ size }: { readonly size: ComposerSize }) {
  return (
    <div
      className="fy-composer fy-dls__composer"
      data-composer-layout="phone"
      data-composer-size={size}
      data-composer-empty=""
    >
      <div className="fy-composer-row">
        <div className="fy-composer-dock" data-composer-dock="start">
          <span className="fy-composer-icon">
            <Plus aria-hidden="true" size={17} />
          </span>
          <span className="fy-composer-icon">
            <Mic aria-hidden="true" size={17} />
          </span>
        </div>
        <div className="fy-composer-input-layer fy-dls__field">
          <span className="fy-dls__hint">Message…</span>
        </div>
        <div className="fy-composer-dock" data-composer-dock="">
          <span className="fy-composer-send">
            <ArrowUp aria-hidden="true" size={18} strokeWidth={2.5} />
          </span>
        </div>
      </div>
    </div>
  );
}

export function ComposerSizeSample({ size }: { readonly size: ComposerSize }) {
  return (
    <ChoiceSample size={SIZE_SAMPLE_SIZE}>
      <div className="fy-dls" data-dock-sample={size}>
        <div className="fy-dls__layer">
          <MiniComposer size={size} />
        </div>
      </div>
    </ChoiceSample>
  );
}
