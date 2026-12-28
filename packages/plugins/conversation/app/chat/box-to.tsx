/** WHOM THE WORDS GO TO, right over the one message box of a ferret's page while an item stands over its chat: the item, or with one press the chat. */
import { Pencil } from 'lucide-react';
import type { BoxTo } from './item-box.ts';

export function BoxToLine({
  to,
  topic,
  closed = false,
  waits = false,
  onSwitch,
}: {
  readonly to: BoxTo;
  readonly topic: string;
  /** The item is over: what is typed is still about it, and goes to the ferret as a message. */
  readonly closed?: boolean;
  /** Unsent words wait on the other side. */
  readonly waits?: boolean;
  readonly onSwitch: () => void;
}) {
  return (
    <div className="fy-box-to" data-box-to={to}>
      <span className="fy-box-to__who">
        To: <b>{to === 'item' ? topic : 'the chat'}</b>
        {to === 'item' && closed ? ' (closed)' : null}
      </span>
      <button className="fy-box-to__switch" data-box-switch="" onClick={onSwitch} type="button">
        {waits ? <Pencil aria-hidden="true" size={13} /> : null}
        {to === 'item' ? 'Write to the chat' : 'Answer the item'}
        {waits ? <span className="sr-only">, unsent words wait there</span> : null}
      </button>
    </div>
  );
}
