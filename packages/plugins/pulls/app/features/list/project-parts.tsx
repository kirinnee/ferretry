/**
 * The project page's Issues and Releases tabs (they were sections of the PRs tab): the same sections the PRs tab drew,
 * now one to a tab. A project that is not watched has nothing read, so the tab says so.
 */
import { useNow } from '@ferretry/app/ui';
import type { PullsClient } from '../../lib/client.ts';
import { IssuesSection } from '../issues/issues-section.tsx';
import { ReleasesSection } from '../releases/releases-section.tsx';

interface PartProps {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly project: string;
  readonly onNavigate: (to: string) => void;
  readonly nowMs?: number;
}

export function ProjectIssues({ client, daemon, project, onNavigate, nowMs }: PartProps) {
  const now = useNow(nowMs);
  return <IssuesSection client={client} daemon={daemon} nowMs={now} onOpen={onNavigate} project={project} />;
}

export function ProjectReleases({ client, daemon, project, onNavigate, nowMs }: PartProps) {
  const now = useNow(nowMs);
  return <ReleasesSection client={client} daemon={daemon} nowMs={now} onOpen={onNavigate} project={project} />;
}
