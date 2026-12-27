import { daemonOfClient } from '@ferretry/app';
import { newFerretHandoff, type FerretsFileAbout } from '@ferretry/core-ferrets/contract';
import { MessageSquareQuote } from 'lucide-react';
import { useState } from 'react';
import type { ProjectsClient } from '../../lib/client.ts';
import type { FerretRow } from '../../lib/ferrets.ts';
import { ferretPath } from '../../lib/paths.ts';
import { startFerretHref } from '../../lib/start-href.ts';
import { askWords, putWordsInBox } from './ask-words.ts';

const STATE_WORDS: Readonly<Record<FerretRow['state'], string>> = {
  starting: 'starting',
  working: 'working',
  idle: 'waiting',
  stopped: 'stopped',
};

/**
 * "ASK A FERRET ABOUT THIS": the list of this project's ferrets, by name and state (it always opens, also with one ferret, and
 * ends with "A new ferret"). Choosing one opens ITS chat with the path (and the marked or selected lines as `> ` lines) in its
 * message box; "A new ferret" opens New ferret with the same words in its "what to do" box. NOTHING is sent.
 */
export function AskFerretMenu({
  client,
  daemon,
  folder,
  ferrets,
  about,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly folder: string;
  readonly ferrets: readonly FerretRow[];
  readonly about: () => FerretsFileAbout;
  readonly onNavigate: (to: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // The words are read when the menu OPENS, while the person's selection still stands (a press elsewhere would clear it).
  const [words, setWords] = useState('');
  const daemonId = daemonOfClient(client);
  const choose = (ferret: FerretRow): void => {
    setOpen(false);
    if (daemonId !== undefined) putWordsInBox(daemonId, ferret.id, words);
    onNavigate(ferretPath(daemon, ferret.id));
  };
  const chooseNew = (): void => {
    setOpen(false);
    newFerretHandoff.give(daemon, words);
    onNavigate(startFerretHref(daemon, folder));
  };
  return (
    <span className="relative" data-ask-ferret="">
      <button
        type="button"
        className="kt-btn kt-btn--sm"
        aria-haspopup="menu"
        aria-expanded={open}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          if (!open) setWords(askWords(about()));
          setOpen(!open);
        }}
      >
        <MessageSquareQuote size={13} aria-hidden="true" />
        Ask a ferret about this
      </button>
      {open && (
        <div
          className="kt-panel absolute right-0 z-10 m-0 mt-1 grid min-w-48 list-none gap-0 p-1"
          role="menu"
          aria-label="Ask a ferret about this"
        >
          {ferrets.map(ferret => (
            <div key={ferret.id} role="none">
              <button
                type="button"
                role="menuitem"
                className="flex min-h-control w-full items-center justify-between gap-sm rounded-control px-xs text-left hover:bg-surface-2"
                onClick={() => choose(ferret)}
                data-ask-ferret-row={ferret.id}
              >
                <span className="min-w-0 truncate text-ui">{ferret.name}</span>
                <span className="text-2xs text-muted">{STATE_WORDS[ferret.state]}</span>
              </button>
            </div>
          ))}
          <div role="none">
            <button
              type="button"
              role="menuitem"
              className="flex min-h-control w-full items-center rounded-control px-xs text-left text-ui hover:bg-surface-2"
              onClick={chooseNew}
              data-ask-ferret-new=""
            >
              A new ferret
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
