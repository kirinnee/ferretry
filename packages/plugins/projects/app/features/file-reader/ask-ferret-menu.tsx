import { useAppHook } from '@ferretry/app';
import { ContextMenu, type ContextMenuItem, type MenuAnchor, useInputModality } from '@ferretry/app/ui';
import { newFerretHandoff, type FerretsFileAbout } from '@ferretry/core-ferrets/contract';
import { CONVERSATION_KEEP_WORDS_HOOK, CONVERSATION_PROVIDED_APP_HOOKS } from '@ferretry/plugin-conversation/contract';
import { MessageSquareQuote } from 'lucide-react';
import { useRef, useState } from 'react';
import type { FerretRow } from '../../lib/ferrets.ts';
import { ferretPath } from '../../lib/paths.ts';
import { startFerretHref } from '../../lib/start-href.ts';
import { askWords } from './ask-words.ts';

const STATE_WORDS: Readonly<Record<FerretRow['state'], string>> = {
  starting: 'Starting',
  working: 'Working',
  idle: 'Rests',
  stopped: 'Stopped',
};

/** Said on a ferret's row when no Conversation on this machine can put words in its box. */
export const NO_BOX_WORDS = 'Needs Conversation on this machine';

/** Running ferrets first (the order they came in), stopped ones after them behind a "Stopped" heading. */
export const askMenuItems = (
  ferrets: readonly FerretRow[],
  choose: (ferret: FerretRow) => void,
  chooseNew: () => void,
  canPut: boolean,
): readonly ContextMenuItem[] => {
  const live = ferrets.filter(ferret => ferret.state !== 'stopped');
  const stopped = ferrets.filter(ferret => ferret.state === 'stopped');
  const row = (ferret: FerretRow, heading?: string): ContextMenuItem => ({
    key: ferret.id,
    label: ferret.name,
    hint: canPut ? STATE_WORDS[ferret.state] : NO_BOX_WORDS,
    disabled: !canPut,
    onSelect: () => choose(ferret),
    ...(heading === undefined ? {} : { heading, separatorBefore: true }),
  });
  return [
    ...live.map(ferret => row(ferret)),
    ...stopped.map((ferret, index) => row(ferret, index === 0 ? 'Stopped' : undefined)),
    { key: '', label: 'A new ferret', separatorBefore: live.length + stopped.length > 0, onSelect: chooseNew },
  ];
};

/**
 * "ASK A FERRET ABOUT THIS": the app's own menu (Escape, arrows, a height that fits the screen) listing this project's ferrets, running
 * ones first, and ending with "A new ferret" (it always opens, also with one ferret). Choosing a ferret opens ITS chat with the path (and
 * the marked or selected lines as `> ` lines) put after the words already in its box, through Conversation's `conversation.keep-words`,
 * which keeps them until the box has read its saved draft; "A new ferret" opens New ferret with the same words. NOTHING is sent.
 */
export function AskFerretMenu({
  daemon,
  folder,
  ferrets,
  about,
  onNavigate,
}: {
  readonly daemon: string;
  readonly folder: string;
  readonly ferrets: readonly FerretRow[];
  readonly about: () => FerretsFileAbout;
  readonly onNavigate: (to: string) => void;
}) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  // The words are read when the menu OPENS, while the person's selection still stands (a press elsewhere would clear it).
  const [words, setWords] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  const { touchAffected } = useInputModality();
  const provided = useAppHook(daemon, CONVERSATION_KEEP_WORDS_HOOK);
  const keeper = CONVERSATION_PROVIDED_APP_HOOKS[CONVERSATION_KEEP_WORDS_HOOK](provided) ? provided : undefined;
  const choose = (ferret: FerretRow): void => {
    keeper?.keep(ferret.id, words);
    onNavigate(ferretPath(daemon, ferret.id));
  };
  const chooseNew = (): void => {
    newFerretHandoff.give(daemon, words);
    onNavigate(startFerretHref(daemon, folder));
  };
  return (
    <span className="relative" data-ask-ferret="">
      <button
        type="button"
        className="kt-btn kt-btn--sm shrink-0"
        aria-label="Ask a ferret about this"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        ref={trigger}
        onMouseDown={event => event.preventDefault()}
        onClick={() => {
          const rect = trigger.current?.getBoundingClientRect();
          setWords(askWords(about()));
          setAnchor({ x: rect?.left ?? 0, y: rect?.bottom ?? 0, end: rect?.right ?? 0 });
        }}
      >
        <MessageSquareQuote size={13} aria-hidden="true" />
        Ask a ferret
      </button>
      <ContextMenu
        open={anchor !== null}
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel="Ask a ferret about this"
        items={askMenuItems(ferrets, choose, chooseNew, keeper !== undefined)}
        onClose={() => setAnchor(null)}
        touch={touchAffected}
        triggerRef={trigger}
      />
    </span>
  );
}
