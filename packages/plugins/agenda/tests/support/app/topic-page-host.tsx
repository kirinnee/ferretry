/**
 * THE TOPIC PAGE WITH THE AGENDA'S PANELS IN ITS SLOTS. The page is Topics' and draws its Decisions and Log tabs from whatever the Agenda
 * puts in `topics.decisions` and `topics.log`; a suite of what those tabs say draws the real page over a shell that places the real panels
 * there, and may place more (Board's, Loops') or move a plugin's screen to an address. Everything the panels read is scripted in
 * `topic-world.ts`.
 */

import { ITEM_TOPIC_PAGE_SLOT, TOPIC_DECISIONS_SLOT, TOPIC_LOG_SLOT } from '@ferretry/plugin-topics/contract';
import { type ComponentProps, type ReactNode, useMemo } from 'react';
import { TopicPage as RealTopicPage } from '../../../../topics/app/features/topic-page.tsx';
import { TopicShell, type TopicShellProps } from '../../../../topics/tests/support/app/topic-shell.tsx';
import { createTopicDecisionsPanel, createTopicLogPanel } from '../../../app/views/agenda-topic-panels.tsx';
import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import type { TopicRuntime } from '../../../../topics/app/lib/topic-runtime.ts';
import { ItemTopicPage } from '../../../../topics/app/views/item-topic-page.tsx';

export type { TopicPanel } from '../../../../topics/tests/support/app/topic-shell.tsx';

export type TopicPageHostProps = Omit<
  ComponentProps<typeof RealTopicPage>,
  'runtime'
> /** The scripted machine (`topic-world.ts`): what the Agenda's panels read, and what the page reads (`client`, `daemon`). */ & {
  readonly runtime: AgendaRuntime;
} & Pick<TopicShellProps, 'href' | 'off'> & {
    /** Panels other plugins place, by slot (the Agenda's two are always there). */
    readonly panels?: TopicShellProps['panels'];
  };

export function TopicPage({ panels = {}, href, off, ...page }: TopicPageHostProps) {
  const agenda = page.runtime as unknown as AgendaRuntime;
  const placed = useMemo(() => {
    const Decisions = createTopicDecisionsPanel(agenda);
    const Log = createTopicLogPanel(agenda);
    return {
      [TOPIC_DECISIONS_SLOT]: [{ plugin: 'agenda', id: 'topic-decisions', view: Decisions as never }],
      [TOPIC_LOG_SLOT]: [{ plugin: 'agenda', id: 'topic-log', view: Log as never }],
    };
  }, [agenda]);
  return (
    <TopicShell href={href} off={off} panels={{ ...placed, ...panels }}>
      <RealTopicPage {...page} runtime={page.runtime as unknown as TopicRuntime} />
    </TopicShell>
  );
}

/** A shell with Topics' panel for one page of a topic inside an item of the Agenda in its slot, as a machine with Topics on has it. */
export const ItemTopicPageShell = ({ children }: { readonly children: ReactNode }) => (
  <TopicShell
    panels={{ [ITEM_TOPIC_PAGE_SLOT]: [{ plugin: 'topics', id: 'item-topic-page', view: ItemTopicPage as never }] }}
  >
    {children}
  </TopicShell>
);
