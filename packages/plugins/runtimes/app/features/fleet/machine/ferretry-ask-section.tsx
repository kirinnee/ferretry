/**
 * Settings › Agents › Ferretry Free and Ferretry Strict: how each one's questions are met. The choice is a word in
 * `harness-ferretry.yaml` (`app/lib/ferretry-ask-file.ts`); it saves as soon as it is picked and the harness reads it at the
 * next question, so a running ferret follows without a restart.
 */

import { Segmented, SettingRow } from '@ferretry/app';
import { useCallback, useEffect, useState } from 'react';
import {
  FERRETRY_AGENTS,
  FERRETRY_ASK_FILE,
  FERRETRY_ASK_PLUGIN,
  FERRETRY_ASK_WAYS,
  type FerretryAgent,
  type FerretryAsk,
} from '../../../../contract/index.ts';
import { useConfigFileChanges } from '../../../hooks/use-config-file-changes.ts';
import type { LiveRuntimesClient } from '../../../lib/client.ts';
import { reasonOf } from '../../../lib/config-files.ts';
import { type FerretryAskView, readFerretryAsks, saveFerretryAsk } from '../../../lib/ferretry-ask-file.ts';
import { cn } from '../../../ui.ts';
import { Block, FleetGroup } from '../shell/fleet-group.tsx';
import {
  FERRETRY_AGENT_NAMES,
  FERRETRY_ASK_EXPLANATION,
  FERRETRY_ASK_HINT,
  FERRETRY_ASK_WORDS,
  HELD_CHANGE_SENTENCE,
} from './agents-words.ts';

const BROKEN = `${FERRETRY_ASK_FILE} has a problem; fix it in the Files panel first.`;

export function FerretryAskSection({ client }: { readonly client: LiveRuntimesClient }) {
  const [view, setView] = useState<FerretryAskView | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const read = useCallback((): (() => void) => {
    let live = true;
    readFerretryAsks(client).then(
      now => {
        if (live) setView(now);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client]);
  useEffect(read, [read]);
  useConfigFileChanges(client, FERRETRY_ASK_FILE, () => void read(), FERRETRY_ASK_PLUGIN);

  const pick = (agent: FerretryAgent, way: FerretryAsk): void => {
    setBusy(true);
    setRefusal(null);
    saveFerretryAsk(client, agent, way).then(
      result => {
        setBusy(false);
        if (result === 'broken') return setRefusal(BROKEN);
        setView(now =>
          now === null || typeof now === 'string'
            ? now
            : { asks: { ...now.asks, [agent]: way }, held: result === 'held' },
        );
      },
      (failure: unknown) => {
        setBusy(false);
        setRefusal(reasonOf(failure));
      },
    );
  };

  if (view === null || view === 'off') return null;
  const problem = view === 'broken' ? BROKEN : refusal;
  const held = view !== 'broken' && view.held;
  return (
    <FleetGroup label="Ferretry Free and Ferretry Strict" name="ferretry-permissions">
      {view === 'broken'
        ? null
        : FERRETRY_AGENTS.map(agent => (
            <SettingRow
              key={agent}
              name={FERRETRY_AGENT_NAMES[agent]}
              hint={FERRETRY_ASK_WORDS[view.asks[agent]].line}
              explanation={FERRETRY_ASK_EXPLANATION}
              wide
              control={() => (
                <Segmented
                  label={`Questions of ${FERRETRY_AGENT_NAMES[agent]}`}
                  value={view.asks[agent]}
                  disabled={busy}
                  onChange={way => pick(agent, way)}
                  options={FERRETRY_ASK_WAYS.map(way => ({ id: way, label: FERRETRY_ASK_WORDS[way].title }))}
                />
              )}
            />
          ))}
      <Block>
        {problem === null ? (
          <p
            {...(held ? { role: 'status' } : {})}
            className={cn('m-0 text-meta leading-base', held ? 'text-warn' : 'text-muted')}
            data-ferretry-ask-note={held ? 'held' : ''}
          >
            {held ? HELD_CHANGE_SENTENCE : FERRETRY_ASK_HINT}
          </p>
        ) : (
          <p role="alert" className="m-0 text-meta leading-base text-err" data-ferretry-ask-note="problem">
            {problem}
          </p>
        )}
      </Block>
    </FleetGroup>
  );
}
