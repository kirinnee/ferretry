/**
 * The ferret's header as panels on `ferret.toolbar`: its name, its status and Actions ▾. Each is made once per daemon from
 * the half's own client and reads the ferret named by the shell's `subject`. The frame around them is the host's
 * (Conversation's chat screen mounts the slot).
 */

import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { FerretName } from '../features/header/name-panel.tsx';
import { ActionsPanel } from '../features/header/actions-panel.tsx';
import { FerretLifecycle, FerretStatus } from '../features/header/status-panel.tsx';
import '../features/header/ferret-actions.css';
import type { LiveFerretsClient } from '../lib/client.ts';
import { useFerret } from '../lib/ferret-read.ts';
import { StartedBy, WorksAlone } from '../features/header/started-by.tsx';
import { ferretChatHref } from '../features/new-ferret/hrefs.ts';
import { ferretLabel } from '../lib/ferret-title.ts';
import { daemonOfClient } from '@ferretry/app';
import { useLayoutMode } from '../ui.ts';

export const createNamePanel =
  (client: LiveFerretsClient): AppComponent<PanelProps> =>
  ({ subject }) => {
    const { read } = useFerret(client, subject);
    // The parent is read by its own id (an archived one too); a parent that cannot be read draws no line rather than a broken link.
    const parentId = read.kind === 'ready' ? read.ferret.parent : undefined;
    const parent = useFerret(client, parentId).read;
    const compact = useLayoutMode() === 'drawer';
    if (read.kind !== 'ready') return null;
    const daemon = daemonOfClient(client);
    const auto = read.ferret.mode === 'auto';
    const startedBy =
      parentId !== undefined && daemon !== undefined && parent.kind === 'ready' ? (
        <StartedBy
          auto={auto}
          compact={compact}
          href={ferretChatHref(daemon, parentId)}
          name={ferretLabel(parent.ferret)}
        />
      ) : // An Auto ferret with no ferret above it says what it is on its own: it cannot reach the person except through Ferretry.
      auto && parentId === undefined ? (
        <WorksAlone compact={compact} />
      ) : undefined;
    return <FerretName compact={compact} ferret={read.ferret} startedBy={startedBy} />;
  };

export const createStatusPanel =
  (client: LiveFerretsClient): AppComponent<PanelProps> =>
  ({ subject }) => {
    const { read, reload } = useFerret(client, subject);
    const compact = useLayoutMode() === 'drawer';
    return read.kind === 'ready' ? (
      <span className="fy-ferret-statusline">
        <FerretStatus compact={compact} ferret={read.ferret} />
        <FerretLifecycle client={client} compact={compact} ferret={read.ferret} reload={reload} />
      </span>
    ) : null;
  };

export const createActionsPanel =
  (client: LiveFerretsClient): AppComponent<PanelProps> =>
  // Keyed by the ferret: rows another plugin offered (their `run` closures target the ferret they were offered for), the
  // open form and any alert belong to one ferret, so a different one starts the panel, and the slot's panels, afresh.
  ({ subject }) => <ActionsPanel client={client} key={subject ?? ''} subject={subject} />;
