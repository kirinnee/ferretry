import { daemonSettingsHref, usePluginOffered } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { KanbanSquare } from 'lucide-react';
import { createElement, type ReactNode, useEffect, useState } from 'react';
import type { ProjectInfo, ProjectsInsights } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { readMergeConsent } from '../../lib/merge-consent-api.ts';
import { projectSettingsScreenPath } from '../../lib/paths.ts';
import { ProjectBoardSwitch } from '../../views/project-board-switch.tsx';
import { ProjectRepos } from '../clone-repo/project-repos.tsx';
import { ProjectAccountLinks } from '../create-project/account-links.tsx';
import { cardSpec, type CardId, SETTINGS_CARDS } from './settings-cards.ts';
import { mergeSummary } from '../project-setup/merging-model.ts';
import { ProjectMergingLine } from '../project-setup/merging-line.tsx';
import { Section } from './section.tsx';

const folderName = (path: string): string =>
  path
    .split('/')
    .filter(part => part !== '')
    .pop() ?? path;

/** The consent in force, as one word (the label the Merging editor itself uses); undefined until it is read. */
function useMergingWord(client: ProjectsClient, projectId: string): string | undefined {
  const [word, setWord] = useState<string | undefined>(undefined);
  useEffect(() => {
    let stale = false;
    setWord(undefined);
    readMergeConsent(client, projectId).then(
      answer => !stale && setWord(mergeSummary(answer.setting)),
      (cause: unknown) => !stale && setWord(`Not read: ${reasonOf(cause)}`),
    );
    return () => {
      stale = true;
    };
  }, [client, projectId]);
  return word;
}

interface Card {
  readonly id: CardId;
  readonly title: string;
  /** How it IS, in one strong word; absent while nothing knows it (never guessed). */
  readonly word: string | undefined;
  readonly link: string;
  /** What opens behind the card: the editor that exists today, nothing of it written anew. */
  readonly editor: ReactNode;
  /** A card that only goes elsewhere has no editor and its link navigates. */
  readonly to?: string;
}

/**
 * SETTINGS (`?tab=settings`, the gear): six cards, each says how it IS in one strong word and has one link. The editors that exist
 * today open behind them. Two columns on the phone, three wide. Provenance, Elsewhere, More and Runs are gone; Releases and Issues
 * are tabs, and the phone news and the webhook stand in "News on your phone".
 */
/** A link may open a card at once: `?tab=settings&card=account`. */
const openedByAddress = (): CardId | undefined => {
  const named = new URLSearchParams(globalThis.location?.search ?? '').get('card');
  return SETTINGS_CARDS.find(card => card.id === named)?.id;
};

export function SettingsTab({
  client,
  daemon,
  project,
  boardOffered,
  phoneNews,
  onAccountsSaved,
  onNavigate,
}: {
  readonly client: ProjectsClient;
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly boardOffered: boolean;
  readonly phoneNews: ProjectsInsights | undefined;
  readonly onAccountsSaved: () => void;
  readonly onNavigate: (to: string) => void;
}) {
  const limitsOffered = usePluginOffered(daemon, 'terminals');
  const merging = useMergingWord(client, project.id);
  const [open, setOpen] = useState<CardId | undefined>(openedByAddress);
  const repoCount = (project.repos?.length ?? 0) + (project.extraRepos?.length ?? 0);
  const accountCount = project.accounts?.length ?? 0;
  const cards: readonly Card[] = [
    {
      id: 'folder',
      title: cardSpec('folder').title,
      word: folderName(project.path),
      link: cardSpec('folder').link,
      editor: null,
      to: projectSettingsScreenPath(daemon, project.id),
    },
    {
      id: 'repositories',
      title: cardSpec('repositories').title,
      word: repoCount === 1 ? '1 repository' : `${repoCount} repositories`,
      link: cardSpec('repositories').link,
      editor: (
        <ProjectRepos key={project.id} client={client} daemon={daemon} project={project} onCloned={onAccountsSaved} />
      ),
    },
    {
      id: 'account',
      title: cardSpec('account').title,
      word: accountCount === 0 ? 'None linked' : accountCount === 1 ? '1 linked' : `${accountCount} linked`,
      link: cardSpec('account').link,
      // Keyed by project: an open editor's draft must not follow the person to the next project.
      editor: (
        <ProjectAccountLinks
          key={project.id}
          client={client}
          project={project}
          edit={{ projectId: project.id, onSaved: onAccountsSaved }}
        />
      ),
    },
    {
      id: 'merging',
      title: cardSpec('merging').title,
      word: merging,
      link: cardSpec('merging').link,
      editor: <ProjectMergingLine key={project.id} client={client} projectId={project.id} />,
    },
    ...(phoneNews === undefined
      ? []
      : [
          {
            id: 'news' as const,
            title: cardSpec('news').title,
            word: undefined,
            link: cardSpec('news').link,
            editor: createElement(phoneNews.panel as never, { project: project.id, daemon }),
          },
        ]),
    ...(limitsOffered
      ? [
          {
            id: 'limits' as const,
            title: cardSpec('limits').title,
            word: undefined,
            link: cardSpec('limits').link,
            editor: null,
            to: daemonSettingsHref(daemon, 'terminals', 'limits'),
          },
        ]
      : []),
  ];
  const opened = cards.find(card => card.id === open);
  return (
    <>
      <ul
        className="m-0 grid list-none grid-cols-2 gap-sm p-0 md:grid-cols-3"
        data-project-settings-cards=""
        aria-label="Settings"
      >
        {cards.map(card => (
          <li className="flex min-w-0" key={card.id}>
            <section
              aria-label={card.title}
              className="kt-panel grid min-w-0 flex-1 content-start gap-xs p-panel"
              data-project-settings-card={card.id}
            >
              <h2 className="m-0 text-meta font-medium text-muted">{card.title}</h2>
              {card.word !== undefined && (
                <p className="m-0 min-w-0 text-title font-semibold text-fg [overflow-wrap:anywhere]">{card.word}</p>
              )}
              {card.to === undefined ? (
                <button
                  aria-expanded={open === card.id}
                  className="kt-btn kt-btn--sm min-h-[44px] w-fit"
                  data-project-settings-link={card.id}
                  type="button"
                  onClick={() => setOpen(current => (current === card.id ? undefined : card.id))}
                >
                  {card.link}
                </button>
              ) : (
                <RouteLink
                  className="kt-btn kt-btn--sm min-h-[44px] w-fit no-underline"
                  data-project-settings-link={card.id}
                  onNavigate={onNavigate}
                  to={card.to}
                >
                  {card.link}
                </RouteLink>
              )}
            </section>
          </li>
        ))}
      </ul>
      {opened !== undefined && (
        <section
          aria-label={opened.title}
          className="kt-panel grid min-w-0 gap-sm p-panel"
          data-project-settings-editor={opened.id}
        >
          <h2 className="m-0 text-title font-semibold text-fg">{opened.title}</h2>
          {opened.editor}
        </section>
      )}
      {/* With Board off on this daemon (the work switch) the page offers no trace of it. */}
      {boardOffered && (
        <Section icon={<KanbanSquare className="text-muted" size={16} aria-hidden="true" />} title="Board">
          <ProjectBoardSwitch client={client} projectId={project.id} />
        </Section>
      )}
    </>
  );
}
