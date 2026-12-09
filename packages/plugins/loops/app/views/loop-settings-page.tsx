/**
 * PROJECT › LOOPS › SETTINGS (PLAN §14b): every limit a project's loops run under, with its default. A LOWER number applies at
 * once; a RAISE is held for your OK, and the screen says so before send (from the contract's own rules) and keeps showing the
 * number in effect after, with the change listed as waiting.
 */
import { Button, RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import { DEFAULT_PROJECT_LOOP_SETTINGS, type LoopSettingsAnswer } from '../../contract/index.ts';
import type { LoopsRuntime } from '../lib/loops-runtime.ts';
import { loopsPath, navigateTo } from '../lib/paths.ts';
import { useHeld } from '../lib/use-held.ts';
import { useRequestId } from '../lib/use-request-id.ts';
import { buildPatch, PROJECT_SETTING_DEFS, raisesOf, settingRows } from '../lib/vm-settings.ts';
import { Failed, HeldNote, Loading, Waiting } from './parts/parts.tsx';

export const LoopSettingsPage = ({
  runtime,
  project,
}: {
  readonly runtime: LoopsRuntime;
  readonly project: string;
}) => {
  const { state, reload } = useHeld(
    project,
    () => runtime.loops.peekSettings(project),
    () => runtime.loops.settings(project),
  );
  const [draft, setDraft] = useState<Readonly<Record<string, string>>>({});
  const [answer, setAnswer] = useState<LoopSettingsAnswer | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const current = state.status === 'ready' ? state.value.settings : {};
  const patch = buildPatch(PROJECT_SETTING_DEFS, current, draft);
  const requestId = useRequestId(patch);
  if (state.status === 'loading') return <Loading what="the limits" />;
  if (state.status === 'error') return <Failed refusal={state.refusal} retry={reload} />;

  const rows = settingRows(PROJECT_SETTING_DEFS, state.value.settings, state.value.defaults);
  const raises = raisesOf('project', state.value.settings, patch);
  const changed = Object.keys(patch.set).length + patch.unset.length > 0;
  const raised = (key: string): boolean => raises.some(sentence => sentence.startsWith(`${key} `));

  const save = async (): Promise<void> => {
    setProblem(undefined);
    setSending(true);
    const reply = await runtime.loops.patchSettings(project, patch, requestId);
    setSending(false);
    if (!reply.ok) return setProblem(reply.error.message);
    setDraft({});
    setAnswer(reply.value);
    if (reply.value.outcome !== 'held') reload();
  };

  return (
    <section className="fy-loops" aria-label="Loop limits">
      <RouteLink to={loopsPath()} onNavigate={navigateTo} className="fy-loops-link">
        ← All loops
      </RouteLink>
      <h1>Loop limits</h1>
      <p>
        For every loop of this project ({project === 'unfiled' ? 'Unfiled' : project}). A loop may only tighten these.
      </p>
      <HeldNote held={state.held} refusal={state.refusal} />
      {state.value.file === 'absent' ? <p className="fy-loops-note">No file yet: the defaults apply.</p> : null}
      {state.value.file === 'invalid' ? (
        <p className="fy-loops-note" role="alert">
          The file is not valid, so the last good copy is in effect.
        </p>
      ) : null}
      <ul className="fy-loops-list">
        {rows.map(row => (
          <li key={row.key} className="fy-loops-row">
            <label>
              <span>{row.label}</span>
              <input
                inputMode="decimal"
                aria-label={row.label}
                placeholder={row.optional ? 'no limit of its own' : ''}
                value={draft[row.key] ?? (row.value === undefined ? '' : String(row.value))}
                onChange={event => setDraft({ ...draft, [row.key]: event.target.value })}
              />
            </label>
            <small>
              Now {row.shown} · {row.defaultShown}
              {raised(row.key) ? ' · waits for your OK' : ''}
            </small>
          </li>
        ))}
      </ul>
      {raises.length === 0 ? null : <Waiting sentences={raises} />}
      {answer === undefined ? null : answer.outcome === 'held' ? (
        <Waiting sentences={answer.sentences} />
      ) : (
        <p className="fy-loops-note" role="status">
          Applied.
        </p>
      )}
      {problem === undefined ? null : (
        <p className="fy-loops-note" role="alert">
          {problem}
        </p>
      )}
      <Button variant="primary" busy={sending} disabled={sending || !changed} onClick={() => void save()}>
        Save
      </Button>
    </section>
  );
};

/** The defaults, as the daemon names them, for a screen test and the project that has no file. */
export const PROJECT_DEFAULTS = DEFAULT_PROJECT_LOOP_SETTINGS;
