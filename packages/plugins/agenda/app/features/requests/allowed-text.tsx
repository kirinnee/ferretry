/**
 * THE TEXT A YES LETS THROUGH, whole: the question's own words and every tab that holds what is allowed. Nobody has to read it to a last line first: a yes waits
 * only for the text to be IN HAND and drawn whole (every sign of it shown). One part for the card of a request, so every card holds the same yes for the same reason.
 */
import { ShownWhole, WorkProse } from '@ferretry/app';
import { type ReactNode, useState } from 'react';
import type { AskFull } from '../../../contract/index.ts';
import type { AskTabText } from '../../lib/ask-view.ts';

/** What stands by the buttons that allow while the whole text is not in hand. */
export const TEXT_UNREAD_WORDS = 'The whole text could not be read. Try again.';

/** The labels that give nothing: they never wait, and are drawn calm, never as the first choice. */
export const NO_LABELS: readonly string[] = ['No', 'no', 'Not now', 'Reject'];

/** A tab that only tells more about the question stays folded; every other tab holds what is allowed and stands open, inside the text. */
export const isMoreTab = (tab: AskTabText): boolean => /^more\b/iu.test(tab.name.trim());

/**
 * A tab's text carries its own fence (three back-ticks above and below the command): for the eye only that first and last line go, so the
 * command stands as written. The first line goes only when nothing but the fence and one word of a language stands on it; any other text is shown as it is.
 */
export const unfenced = (body: string): string => {
  const lines = body.split('\n');
  const first = lines[0] ?? '';
  const last = lines[lines.length - 1] ?? '';
  return lines.length >= 2 && /^\s*```[\w+#.-]{0,20}\s*$/u.test(first) && /^\s*```\s*$/u.test(last)
    ? lines.slice(1, -1).join('\n')
    : body;
};

/** One question's text, whole. */
function Words({
  ask,
  tabs,
  onShown,
  page = false,
}: {
  readonly ask: AskFull;
  readonly tabs: readonly AskTabText[];
  readonly onShown: (whole: boolean) => void;
  /** On a page of its own the text stands at its whole height and the page scrolls. */
  readonly page?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-right-question-text="">
      <div className={`flex min-w-0 flex-col gap-2 whitespace-normal font-sans ${page ? '' : 'text-ui'}`}>
        {/* Words that are not the daemon's (a title, a reason, a description) can hide an address behind a name: the page looks at what stands there, and a yes waits for its word. */}
        <ShownWhole onShown={onShown} written={ask.why}>
          <WorkProse text={ask.why} />
        </ShownWhole>
        {tabs
          .filter(tab => !isMoreTab(tab))
          .map(tab => (
            <section className="min-w-0" data-right-question-tab={tab.name} key={tab.name}>
              <h4 className="m-0 text-cell text-muted">{tab.name}</h4>
              <pre className="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words font-mono text-cell text-fg-soft">
                {unfenced(tab.body)}
              </pre>
            </section>
          ))}
      </div>
      {tabs.filter(isMoreTab).map(tab => (
        <details className="min-w-0" data-right-question-tab={tab.name} key={tab.name}>
          <summary className="cursor-pointer text-cell text-muted">{tab.name}</summary>
          <pre className="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words text-cell text-fg-soft">{tab.body}</pre>
        </details>
      ))}
    </div>
  );
}

/** On a device that may not answer: what the others can choose there, as words and never as buttons. One name alone (Got it) says nothing. */
export function OfferedNames({ names }: { readonly names: readonly string[] }) {
  return names.length < 2 ? null : (
    <div className="min-w-0 text-ui text-muted" data-offered-names="">
      <p className="m-0">The answers there:</p>
      <ul className="m-0 min-w-0 list-disc break-words pl-5">
        {[...new Set(names)].map(name => (
          <li key={name}>{name}</li>
        ))}
      </ul>
    </div>
  );
}

export interface AllowedText {
  /** A yes may be pressed: the whole text is in hand and every sign of it is shown. */
  readonly allowed: boolean;
  readonly words: ReactNode;
}

/** The text of one question and whether a yes to it may be pressed. A different text is not shown yet, whatever was shown before it. */
export function useAllowedText(
  ask: AskFull | undefined,
  tabs: readonly AskTabText[],
  tabsRead: boolean,
  page = false,
): AllowedText {
  /** Whether the page shows every sign of the question's words (a link that hides its address is shown as code instead), for this version. */
  const [shownFor, setShownFor] = useState<string | undefined>();
  // The id beside the version: two questions at version 1 never lend each other the "shown".
  const version = `${String(ask?.id)}:${String(ask?.version)}`;
  const allowed = ask !== undefined && tabsRead && shownFor === version;
  return {
    allowed,
    words:
      ask === undefined ? null : (
        <Words
          ask={ask}
          key={version}
          onShown={whole => setShownFor(before => (whole ? version : before === version ? undefined : before))}
          page={page}
          tabs={tabs}
        />
      ),
  };
}
