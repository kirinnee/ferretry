/**
 * THE OWNER'S DECISION ABOUT A PLAN, DRAWN AS WHAT IT IS.
 *
 * "The owner approved the spec of &F7 (version 2): …" is the Board's message to the task's lead, and a chat draws it as a card on the owner's
 * side: what happened (`Approved`, `Wants changes`, `Parked`), the task's chip, the plan's version, the owner's own words when they wrote any.
 * What the lead was told to do next is NEVER in the card; the text the lead received is one tap away ("Show sent text"), so the card is a
 * reading of it and replaces nothing.
 */

import { Markdown, useReferenceSurface } from '@ferretry/app';
import { browserClipboardWriter, type ClipboardWriter, CopyButton } from '@ferretry/app/ui';
import type { SpecPress } from '../../contract/index.ts';
import { useId, useState } from 'react';

const LABEL: Readonly<Record<SpecPress['kind'], string>> = {
  approved: 'Approved',
  changes: 'Wants changes',
  parked: 'Parked',
};

/** The line under the header: the plan the decision is about, and a plan's own "no loop". */
const aboutLine = (press: SpecPress): string | undefined => {
  if (press.kind === 'parked') return 'Not now';
  const version = `The plan, version ${String(press.version)}`;
  return press.kind === 'approved' && press.noLoop ? `${version}, with no loop` : version;
};

export function PressCard({
  press,
  text,
  write = browserClipboardWriter(),
}: {
  readonly press: SpecPress;
  readonly text: string;
  readonly write?: ClipboardWriter;
}) {
  const surface = useReferenceSurface();
  const [raw, setRaw] = useState(false);
  const rawId = useId();
  const about = aboutLine(press);
  return (
    <div className="fy-board-press" data-board-press-kind={press.kind}>
      <header className="fy-board-press-head">
        <span className="fy-board-press-kind">{LABEL[press.kind]}</span>
        <span className="fy-board-press-chip">
          <Markdown text={`&${press.task}`} {...surface} />
        </span>
      </header>
      {about === undefined ? null : <p className="fy-board-press-about">{about}</p>}
      {press.kind === 'changes' && press.words !== '' ? <p className="fy-board-press-words">{press.words}</p> : null}
      <div className="fy-board-press-raw-bar">
        <button
          aria-controls={rawId}
          aria-expanded={raw}
          className="fy-board-press-raw-toggle"
          onClick={() => setRaw(open => !open)}
          type="button"
        >
          {raw ? 'Hide sent text' : 'Show sent text'}
        </button>
        <CopyButton label="Copy the sent text" text={text} write={write} />
      </div>
      {raw ? (
        <pre className="fy-board-press-raw" id={rawId}>
          {text}
        </pre>
      ) : null}
    </div>
  );
}
