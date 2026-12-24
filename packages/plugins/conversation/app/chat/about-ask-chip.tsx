/**
 * WHAT A MESSAGE TYPED UNDER AN OPEN ASK IS ABOUT: a small chip on the message box with the item's topic. While it is there the
 * message names the item; taken off, the next message is plain chat with the ferret. It can always be put back.
 */

import { Button } from '@ferretry/app/ui';
import { Plus, Reply, X } from 'lucide-react';

export function AboutAskChip({
  topic,
  about,
  onChange,
}: {
  readonly topic: string;
  readonly about: boolean;
  readonly onChange: (about: boolean) => void;
}) {
  if (!about)
    return (
      <Button
        className="fy-about-ask"
        data-about-ask="off"
        icon={<Plus aria-hidden="true" size={14} />}
        onClick={() => onChange(true)}
        size="sm"
        type="button"
        variant="quiet"
      >
        <span className="fy-about-ask__topic">Reply to: {topic}</span>
      </Button>
    );
  return (
    <div className="fy-about-ask" data-about-ask="on">
      <Reply aria-hidden="true" size={14} />
      <span className="fy-about-ask__topic">Reply to: {topic}</span>
      <button
        aria-label={`Not about ${topic}: send a plain message`}
        className="fy-about-ask__off"
        onClick={() => onChange(false)}
        type="button"
      >
        <X aria-hidden="true" size={14} />
      </button>
    </div>
  );
}
