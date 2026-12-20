/**
 * ONE DAEMON'S REGISTRY, BOUND TO THE STORE THAT OWNS ITS FACTS.
 *
 * This half is deliberately thin: it reads the registry slice and the ferret list, holds the one registration status,
 * and hands them to `ProjectsHub`. Everything a reader can see is in the hub, which takes plain values — so the
 * screenshot harness and the unit tier mount the shipped component rather than a stand-in, and neither needs a store.
 *
 * SUGGESTIONS COME FROM THE DAEMON ALONE. A folder a ferret used is suggested too, but the daemon reads the ferret list and judges
 * it with the same predicate as everything else (no temp or scratchpad folder, no linked checkout of a project), so this page
 * adds nothing of its own to the list: `suggestedRows` only hides what was put off and ranks what the daemon answered.
 *
 * DAEMON SCOPING. The client is bound to one daemon and credential, and the registration status is dropped whenever the
 * client changes: a refusal from the laptop must never be read as the workstation's answer, and a success notice naming
 * a path that only exists on one machine is worse than no notice. A successful write refreshes THIS daemon's slice and
 * nothing else.
 */

import { useAppHook, useRouter } from '@ferretry/app';
import { useNow } from '@ferretry/app/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  isProjectsConnectAccount,
  PROJECTS_CONNECT_ACCOUNT_HOOK,
  type RegisterProjectRequest,
} from '../../contract/index.ts';
import { useMachineGroups } from '../hooks/use-machine-groups.ts';
import { useProjectsSlice } from '../hooks/use-projects.ts';
import { useSuggestions } from '../hooks/use-suggestions.ts';
import { type ProjectsClient, reasonOf } from '../lib/client.ts';
import { suggestedRows } from '../lib/suggestions-model.ts';
import { type FerretRow, readFerrets } from '../lib/ferrets.ts';
import { projectPath } from '../lib/paths.ts';
import { tombstoneOf } from '../features/archive/archive-api.ts';
import { alreadyRegistered, insideProjectOf, isHomeFolderRefusal, registerProject } from '../lib/projects-api.ts';
import type { ProjectRegistrationStatus } from '../lib/registration-model.ts';
import { useProjectPins } from '../features/project-switch/pins-store.ts';
import { projectsStoreFor } from './context.ts';
import { ProjectsHub } from './projects-hub.tsx';

export function ProjectsPage({ client, daemon }: { readonly client: ProjectsClient; readonly daemon: string }) {
  const store = projectsStoreFor(client);
  const { navigate } = useRouter();
  const now = useNow();
  const slice = useProjectsSlice(store);
  const pinned = useProjectPins();
  // The list is across machines: the same project on two of them is one row with a chip each. Boards stay per machine.
  const groups = useMachineGroups(daemon, store);
  // Git accounts' connect card, if this machine has that plugin: read here so the flow below is handed what it draws.
  const provided = useAppHook(daemon, PROJECTS_CONNECT_ACCOUNT_HOOK);
  const connectAccount = isProjectsConnectAccount(provided) ? provided : undefined;
  const [ferrets, setFerrets] = useState<{
    readonly rows: readonly FerretRow[] | null;
    readonly error: string | null;
  }>({ rows: null, error: null });
  const [status, setStatus] = useState<ProjectRegistrationStatus | null>(null);

  // The project cards show the ferrets in each project, so the page reads them. A failed read is a status the hub
  // states, never a rethrow.
  useEffect(() => {
    let current = true;
    void readFerrets(client)
      .then(rows => {
        if (current) setFerrets({ rows, error: null });
      })
      .catch((cause: unknown) => {
        if (current) setFerrets(previous => ({ rows: previous.rows, error: reasonOf(cause) }));
      });
    return () => {
      current = false;
    };
  }, [client]);

  /**
   * A STATUS BELONGS TO THE CLIENT IT WAS PRODUCED AGAINST. Switching daemons without a remount would otherwise leave
   * one machine's refusal on another's screen. Dropped DURING the render that changes client rather than in an effect,
   * so the other daemon's notice is never painted at all (React's adjust-state-on-prop-change pattern).
   */
  const [statusOwner, setStatusOwner] = useState<ProjectsClient>(client);
  if (statusOwner !== client) {
    setStatusOwner(client);
    setStatus(null);
  }

  // The client currently on screen, for a write that settles after the props moved on. `useLayoutEffect` because a
  // passive effect leaves a window between commit and sync in which a settling write would read a client this page
  // has already left.
  const onScreen = useRef(client);
  useLayoutEffect(() => {
    onScreen.current = client;
  }, [client]);

  // One list, judged and ranked by the daemon (a scan of the home, and the folders ferrets were started in). Nothing in it is a
  // project until a person taps "Make a project".
  const suggested = useSuggestions(client);
  const rows = suggestedRows(suggested.answer, suggested.dismissedHere);

  /**
   * One write, fenced by the client it was issued with. A registration is the one thing here that outlives a render:
   * the route is synchronous, so a clone can hold this request open for minutes while the shell hands this page a
   * different daemon. Everything after the await is abandoned unless the client is still the one on screen. An
   * abandoned write answers `false`, which keeps the draft: it is not a claim the daemon refused it, it is the honest
   * reading of "this app can no longer tell you what happened".
   */
  const register = async (request: RegisterProjectRequest): Promise<boolean> => {
    const issued = client;
    setStatus({ phase: 'submitting', request });
    try {
      const project = await registerProject(issued, request, {
        onProgress: job => {
          if (onScreen.current === issued) setStatus({ phase: 'submitting', request, job });
        },
      });
      if (onScreen.current !== issued) return false;
      // Compared against the rows read BEFORE the write, which is the only moment "this folder was already
      // registered" is answerable.
      setStatus({
        phase: 'registered',
        request,
        project,
        alreadyRegistered: alreadyRegistered(store.projects(), project),
      });
      await store.refresh().catch(() => {});
      suggested.reload();
      return true;
    } catch (reason) {
      if (onScreen.current !== issued) return false;
      const inside = insideProjectOf(reason);
      const bringBack = tombstoneOf(reason);
      setStatus({
        phase: 'refused',
        request,
        message: reasonOf(reason),
        ...(inside === undefined ? {} : { inside }),
        ...(bringBack === undefined ? {} : { bringBack }),
        ...(isHomeFolderRefusal(reason) ? { home: true as const } : {}),
      });
      return false;
    }
  };

  return (
    <ProjectsHub
      slice={slice}
      suggestions={rows}
      suggestionsError={suggested.error}
      scanning={suggested.answer?.scanning ?? false}
      stoppedBy={suggested.answer?.stoppedBy}
      onNotNow={suggested.dismiss}
      onLookAgain={suggested.rescan}
      ferrets={ferrets.rows}
      daemon={daemon}
      groups={groups}
      pins={{ keys: pinned.pins, toggle: pinned.toggle }}
      status={status}
      onRegister={register}
      onDismiss={() => setStatus(null)}
      projectHref={projectId => projectPath(daemon, projectId)}
      onNavigate={navigate}
      now={now}
      client={client}
      {...(connectAccount === undefined ? {} : { connectAccount })}
      initiallyOpen={typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('add') === '1'}
    />
  );
}
