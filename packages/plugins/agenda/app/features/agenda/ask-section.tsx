/**
 * ONE PART OF AN OPEN ASK: its label, its words, and a quiet "Ask" that puts a quote of the part into the ferret's composer, so a
 * question is always about something. A part may start closed (a long background, the ferret's further tabs): the question stays near.
 * An agenda is a smaller view of a conversation: there is no text field here, only the way to the one below.
 */

import { MessageCircleQuestion } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, WorkProse } from '../../shell.ts';

export interface AskSectionProps {
  /** Names the part (`about`, `background`, `where`): a test and the stylesheet read it. */
  readonly part: string;
  readonly label: string;
  readonly text: string;
  readonly docKey: string;
  /** Puts a quote of this part into the composer. Absent: there is no composer here, so no Ask. */
  readonly onAsk?: ((label: string, text: string) => void) | undefined;
  /** Closed until it is opened: only its label shows. */
  readonly shut?: boolean;
  /** Plugins that asked to change how this kind of text is drawn may (a notice's words only). */
  readonly postProcessing?: 'agenda-text' | undefined;
}

export function AskSection({ part, label, text, docKey, onAsk, shut = false, postProcessing }: AskSectionProps) {
  const body = useId();
  const [open, setOpen] = useState(!shut);
  return (
    <section aria-label={label} className="fy-ask-part" data-ask-part={part}>
      <div className="fy-ask-part__head">
        <h2 className="fy-ask-part__label">
          {shut ? (
            <button
              aria-controls={body}
              aria-expanded={open}
              className="fy-ask-part__toggle"
              onClick={() => setOpen(!open)}
              type="button"
            >
              {label}
            </button>
          ) : (
            label
          )}
        </h2>
        {onAsk === undefined || !open ? null : (
          <Button
            aria-label={`Ask about: ${label}`}
            className="fy-ask-part__ask"
            data-ask-about={part}
            icon={<MessageCircleQuestion aria-hidden="true" size={15} />}
            onClick={() => onAsk(label, text)}
            size="sm"
            type="button"
            variant="quiet"
          >
            Ask
          </Button>
        )}
      </div>
      {open ? (
        <div className="fy-ask-part__text" id={body}>
          <WorkProse docKey={docKey} text={text} {...(postProcessing === undefined ? {} : { postProcessing })} />
        </div>
      ) : null}
    </section>
  );
}
