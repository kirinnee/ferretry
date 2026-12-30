import type { PullsClient } from '../../lib/client.ts';
import type { RunThing } from '../../lib/thing.ts';
import { SideBar, SideFrame, type SideWay } from '../pr-page/way-back.tsx';
import { CiRunPage } from './ci-run-page.tsx';

/** One CI run in a tab beside a ferret's chat. */
export function CiRunSide({
  client,
  daemon,
  thing,
  asked,
  side,
  onNamed,
}: {
  readonly client: PullsClient;
  readonly daemon: string;
  readonly thing: RunThing;
  readonly asked: number;
  readonly side: SideWay;
  readonly onNamed: (name: string) => void;
}) {
  const { project, owner, name, runId, attempt, jobId } = thing;
  return (
    <SideFrame bar={<SideBar side={side} />}>
      <CiRunPage
        asked={asked}
        client={client}
        daemon={daemon}
        onNamed={onNamed}
        runId={runId}
        scope={{ project, repo: { owner, name } }}
        {...(attempt === undefined ? {} : { attempt })}
        {...(jobId === undefined ? {} : { jobId })}
      />
    </SideFrame>
  );
}
