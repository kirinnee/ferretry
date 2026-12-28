/**
 * ONE WHOLE TAB OF A TOPIC (topic pages, plan 2): a data page draws its views with their switch; any other page is words, with each
 * `:::view <id>` line drawn in place. Given the topic's tabs and the tab, nothing from the route, no scrolling area and no heading of
 * its own: it stands as well inside the topic page as inside an item's page.
 */

import type { PageTab } from '../../contract/index.ts';
import { isDataTab, splitViews } from '../lib/topic-pages.ts';
import { WorkProse } from '../shell.ts';
import { TopicReferences } from './topic-references.tsx';
import { DataPage, TopicDataView } from './topic-data-view.tsx';

/** One whole tab of a topic. A data page draws its views; any other page is words, with `:::view <id>` lines drawn in place. */
export function TopicTabBody({
  tabs,
  tab,
  docKey,
  daemon,
  lead,
  client,
}: {
  readonly tabs: readonly PageTab[];
  readonly tab: PageTab;
  readonly docKey: string;
  /** The machine and the leading ferret the words are proved against; without a machine the words stay as they were. */
  readonly daemon?: string | undefined;
  readonly lead?: string | undefined;
  /** The topics half's client, for the fleet reader of `:ferret` and `@file`. */
  readonly client?: object | undefined;
}) {
  const body = <TopicTabContent docKey={docKey} tab={tab} tabs={tabs} />;
  return daemon === undefined ? (
    body
  ) : (
    <TopicReferences client={client} daemon={daemon} lead={lead}>
      {body}
    </TopicReferences>
  );
}

function TopicTabContent({
  tabs,
  tab,
  docKey,
}: {
  readonly tabs: readonly PageTab[];
  readonly tab: PageTab;
  readonly docKey: string;
}) {
  if (isDataTab(tab)) return <DataPage docKey={docKey} tab={tab} />;
  const pieces = splitViews(tab.body);
  if (!pieces.some(piece => piece.kind === 'view'))
    return <WorkProse illustrations docKey={`${docKey}:tab:${tab.id}`} text={tab.body} />;
  return (
    <>
      {pieces.map(piece =>
        piece.kind === 'text' ? (
          <WorkProse
            illustrations
            docKey={`${docKey}:tab:${tab.id}:${String(piece.line)}`}
            key={`t${String(piece.line)}`}
            text={piece.text}
          />
        ) : (
          <TopicDataView docKey={docKey} key={`v${String(piece.line)}`} tabs={tabs} view={piece.id} />
        ),
      )}
    </>
  );
}
