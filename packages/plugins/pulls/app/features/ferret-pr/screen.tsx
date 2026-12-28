/**
 * (The file is named `screen.tsx` so the package's knip entry pattern for lazily loaded views covers it.)
 * The PR & CI strip as a panel (slot `conversation.above-composer`, the ferret as its `subject`). It draws nothing for a
 * ferret with no PR, outside any project, or with no linked account: the daemon says which, and a ferret with nothing to
 * show gets no empty bar.
 */
import { useViewPlace } from '@ferretry/app';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import type { PullsClient } from '../../lib/client.ts';
import { useFerretPull } from './use-ferret-pull.ts';
import { FerretPrStrip } from './strip.tsx';

export const createPanel = (client: PullsClient): AppComponent<PanelProps> =>
  function FerretPrPanel({ subject }: PanelProps) {
    const answer = useFerretPull(client, subject);
    const place = useViewPlace();
    if (answer === undefined || answer.outcome !== 'pull') return null;
    return <FerretPrStrip daemon={place?.daemon} ferret={subject} pull={answer} />;
  };
