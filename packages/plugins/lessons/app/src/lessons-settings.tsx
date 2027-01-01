/**
 * SETTINGS › LEARNING, on one machine: whether NEW ferrets are instructed to learn, and each current
 * ferret's own switch.
 *
 * The machine default is `lessons.yaml`'s `passiveDefault`, written by the daemon through the kernel's config
 * writer; the switch shows the settings in effect afterwards, what waits for the owner when the write was held, and any
 * refusal (a save while another edit of `lessons.yaml` waits for the owner is refused, and says so). It only decides what a new ferret's fixed instructions say; a running ferret is switched on its own,
 * which re-instructs it.
 */

import { useMemo, useState } from 'react';
import { SettingGroup, SettingRow, useAction } from '@ferretry/app';
import { cn, WaitsForYourOk } from '@ferretry/app/ui';
import { type LessonsConnection, lessonsErrorMessage, useLessonsRead } from './api.ts';
import { Badge, Button, Loading } from '@ferretry/app/ui';
import { sessionName } from './model.ts';
import type { FerretLessons } from '../../contract/index.ts';
import { usePassiveLessons } from './passive.tsx';
import { GlobalLessonsEditor } from './global-lessons.tsx';

export interface LessonsSettingsSurfaceProps {
  readonly connection: LessonsConnection;
}

const NOBODY: readonly FerretLessons[] = [];

/** One ferret's switch each, by name. */
function FerretSwitches({
  entries,
  switchFerret,
}: {
  readonly entries: readonly FerretLessons[];
  readonly switchFerret: {
    readonly busy: boolean;
    readonly pending?: readonly unknown[] | undefined;
    readonly run: (ferretId: string, passive: boolean) => unknown;
  };
}) {
  const byId = useMemo(() => new Map(entries.map(entry => [entry.ferretId, entry])), [entries]);
  return entries.map(entry => (
    <SettingRow
      key={entry.ferretId}
      name={sessionName(entry.ferretId, byId)}
      dataAttributes={{ 'data-lessons-ferret': entry.ferretId }}
      control={() => (
        <span className="flex flex-wrap items-center gap-1.5">
          {/* Fixed widths: "On"/"Off" and "Turn on"/"Turn off" differ, so without them each row's button sits at its own x. */}
          <Badge className="w-[50px] justify-center" tone={entry.passive ? 'ok' : 'pend'}>
            {entry.passive ? 'On' : 'Off'}
          </Badge>
          <Button
            size="sm"
            className="min-h-[44px] w-[70px] justify-center"
            // While it saves only the spinner shows (an empty busy label), so the button keeps its 70px and the row its line.
            aria-label={entry.passive ? 'Turn off' : 'Turn on'}
            busy={switchFerret.pending?.[0] === entry.ferretId}
            busyLabel=""
            disabled={switchFerret.busy}
            onClick={() => void switchFerret.run(entry.ferretId, !entry.passive)}
          >
            {entry.passive ? 'Turn off' : 'Turn on'}
          </Button>
        </span>
      )}
    />
  ));
}

/** What a person reads of a switch that was pressed: the machine's own note, or why it was refused. */
function SwitchNote({ note }: { readonly note: string | undefined }) {
  return note === undefined ? null : (
    <li className="py-2 pl-panel pr-1">
      <p role="status" className="m-0 rounded-control bg-surface-2 px-3 py-2 text-meta text-fg-soft">
        {note}
      </p>
    </li>
  );
}

/**
 * The ferrets that do not run. There may be thousands, so the machine is asked for them only when a person presses for them
 * (`docs/lessons.md`).
 */
function EndedFerrets({
  connection,
  running,
}: {
  readonly connection: LessonsConnection;
  readonly running: readonly FerretLessons[];
}) {
  const lessons = usePassiveLessons(connection, { which: 'all' });
  const switchFerret = useAction(lessons.set);
  const entries = useMemo(() => {
    const above = new Set(running.map(entry => entry.ferretId));
    return (lessons.records ?? NOBODY).filter(entry => !above.has(entry.ferretId));
  }, [lessons.records, running]);
  if (lessons.records === null)
    return (
      <li className="py-3 pl-panel pr-1">
        {lessons.unavailable ? (
          <p className="m-0 text-meta text-muted">The ferrets that ended could not be read.</p>
        ) : (
          <Loading kind="panel" compact label="Reading the ferrets that ended…" />
        )}
      </li>
    );
  return (
    <>
      <SwitchNote
        note={switchFerret.error === undefined ? switchFerret.answer?.note : lessonsErrorMessage(switchFerret.error)}
      />
      {entries.length === 0 ? (
        <li className="py-3 pl-panel pr-1">
          <p className="m-0 text-meta text-muted">No ferret has ended on this machine.</p>
        </li>
      ) : (
        <FerretSwitches entries={entries} switchFerret={switchFerret} />
      )}
    </>
  );
}

export function LessonsSettingsSurface({ connection }: LessonsSettingsSurfaceProps) {
  const { api } = connection;
  const lessons = usePassiveLessons(connection, { which: 'running' });
  const [isEndedShown, setEndedShown] = useState(false);
  // The default is read when the tab opens; a save answers the settings then in effect, and what waits for the owner.
  const { value: config, error: unread, set, refresh } = useLessonsRead(connection, (from, call) => from.config(call));
  const saveDefault = useAction(async (passiveDefault: boolean) => {
    const { held = [], ...inEffect } = await api.configure({ body: { passiveDefault } });
    set(() => inEffect);
    return held;
  });
  const held = saveDefault.answer ?? [];
  const problem = saveDefault.error ?? unread;
  const switchFerret = useAction(lessons.set);
  const note = switchFerret.error === undefined ? switchFerret.answer?.note : lessonsErrorMessage(switchFerret.error);

  const on = config?.passiveDefault === true;
  const rows = lessons.records ?? NOBODY;

  return (
    <div className="flex min-w-0 flex-col" data-lessons-settings="">
      <SettingGroup label="New ferrets">
        <SettingRow
          name="Passive lessons for new ferrets"
          hint="Only controls whether new ferrets are INSTRUCTED to learn."
          explanation={
            <>
              Their fixed instructions include <span className="mono">fy lesson suggest "…" --scope global|repo</span>.
              The ferret picks Global or Repo; you can change it in the Lessons hub. Change a running ferret from its
              Actions › Passive lessons, which re-instructs it.
            </>
          }
          control={labelId => (
            <Button
              type="button"
              role="switch"
              aria-checked={on}
              aria-labelledby={labelId}
              busy={saveDefault.busy}
              disabled={config === undefined}
              onClick={() => void saveDefault.run(!on)}
              className={cn(
                'flex min-h-[44px] min-w-[88px] shrink-0 items-center justify-center gap-2 rounded-control border px-3 text-ui font-semibold disabled:opacity-60',
                // Important (!): .kt-btn loads after Tailwind and would otherwise paint On and Off the same.
                on ? '!border-accent !bg-accent-soft !text-accent' : '!border-border !bg-surface-2 !text-muted',
              )}
            >
              {/* While the machine saves, the spinner (the button's own mark) stands where the switch was. */}
              {saveDefault.busy ? null : (
                <span
                  aria-hidden="true"
                  className={cn('relative h-5 w-9 rounded-full transition-colors', on ? 'bg-accent' : 'bg-surface-3')}
                >
                  <span
                    className={cn(
                      'absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow transition-[left]',
                      on ? 'left-[18px]' : 'left-0.5',
                    )}
                  />
                </span>
              )}
              {config === undefined ? '…' : on ? 'On' : 'Off'}
            </Button>
          )}
        >
          <WaitsForYourOk daemon={connection.daemon} file="lessons.yaml" onAnswered={() => void refresh()} />
          {held.length === 0 && problem === undefined ? null : (
            <div className="flex flex-col gap-1 pb-3 pl-panel pr-1">
              {held.map(sentence => (
                <p key={sentence} role="status" className="m-0 text-meta text-warn" data-lessons-held="">
                  Waiting for your approval: {sentence}
                </p>
              ))}
              {problem !== undefined && (
                <p role="alert" className="m-0 text-meta text-err">
                  {lessonsErrorMessage(problem)}
                </p>
              )}
            </div>
          )}
        </SettingRow>
      </SettingGroup>
      <SettingGroup label="Ferrets right now">
        <SwitchNote note={note} />
        {lessons.records === null ? (
          <li className="py-3 pl-panel pr-1">
            {lessons.unavailable ? (
              <p className="m-0 text-meta text-muted" data-lessons-ferrets-unavailable="">
                Which ferrets learn isn’t available on this machine.
              </p>
            ) : (
              <Loading kind="bar" label="Reading which ferrets learn…" />
            )}
          </li>
        ) : rows.length === 0 ? (
          <li className="py-3 pl-panel pr-1">
            <p className="m-0 text-meta text-muted">No ferret runs on this machine now.</p>
          </li>
        ) : (
          <FerretSwitches entries={rows} switchFerret={switchFerret} />
        )}
      </SettingGroup>
      <SettingGroup label="Ferrets that ended">
        {isEndedShown ? (
          <EndedFerrets connection={connection} running={rows} />
        ) : (
          <li className="py-2 pl-panel pr-1">
            <Button size="sm" className="min-h-[44px]" onClick={() => setEndedShown(true)}>
              Show them
            </Button>
          </li>
        )}
      </SettingGroup>
      <GlobalLessonsEditor connection={connection} />
    </div>
  );
}
