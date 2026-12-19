import { SettingFieldset, SettingSaveBar } from '@ferretry/app';
import { RadioChoices, SegmentedChoice, SetupNote, SetupSection } from '@ferretry/app/ui';
import { useState } from 'react';
import type { MachineSwitch } from '../../contract/index.ts';
import type { ProxiesDocument } from '../lib/proxies-config.ts';
import { type Outcome, OutcomeNotes } from './outcome.tsx';

const OFF = 'off';
/** What each proxy-down choice does, in a sentence that says who is protected. */
const DOWN_WORDS = {
  stop: 'Stop: nothing a ferret starts reaches the internet while the proxy is down, so nothing leaves from your own address by surprise.',
  direct:
    'Direct: traffic goes out from this machine’s own address while the proxy is down. You confirm this choice before it takes effect.',
} as const;

/** "Machine proxy": which pool proxy the ferrets’ traffic goes through, and what happens when it is down. */
export function ProxyMachineSection({
  document,
  mayChange,
  save,
}: {
  readonly document: ProxiesDocument;
  readonly mayChange: boolean;
  readonly save: (machine: Pick<MachineSwitch, 'via' | 'onDown'>) => Promise<Outcome>;
}) {
  const { machine, pool } = document.status;
  const [via, setVia] = useState(machine.via);
  const [onDown, setOnDown] = useState(machine.onDown);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const dirty = via !== machine.via || onDown !== machine.onDown;
  return (
    <SetupSection title="Machine proxy" name="proxy-machine" saves="on-save">
      <p className="m-0 max-w-xl text-meta leading-base text-muted">
        Everything the ferrets start (their tools, jobs, terminals and browsers) goes through one proxy of the pool. SSH
        and the link to your devices always stay direct, so a dead proxy can never lock you out.
      </p>
      <SettingFieldset saving={busy} className="flex flex-col gap-3">
        <RadioChoices
          legend="Route through"
          name="proxy-via"
          value={via}
          onChoose={next => {
            setVia(next);
            setOutcome(null);
          }}
          options={[
            { id: OFF, title: 'Off', detail: 'Ferret traffic goes out as it does today.' },
            ...pool.map(one => ({ id: one.name, title: one.name, detail: one.url })),
          ]}
        />
        <SegmentedChoice
          label="If the proxy is down"
          layout="fit"
          value={onDown}
          onChange={next => {
            setOnDown(next);
            setOutcome(null);
          }}
          options={[
            { value: 'stop', label: 'Stop' },
            { value: 'direct', label: 'Direct' },
          ]}
          data-proxy-on-down=""
        />
        <p className="m-0 max-w-xl text-meta leading-base text-muted" data-proxy-on-down-words="">
          {DOWN_WORDS[onDown]}
        </p>
      </SettingFieldset>
      <OutcomeNotes outcome={outcome} waiting={document.waiting} name="proxy-machine" />
      {via !== OFF && !pool.some(one => one.name === via) ? (
        <SetupNote tone="warn" name="proxy-via-missing">
          The proxy “{via}” is not in the pool, so nothing can route through it.
        </SetupNote>
      ) : null}
      <SettingSaveBar
        dirty={dirty}
        saving={busy}
        saved={outcome?.kind === 'saved' && !dirty}
        blocked={!mayChange}
        saveLabel="Save machine proxy"
        saveMarks={{ 'data-proxy-machine-save': '' }}
        onSave={() => {
          setBusy(true);
          void save({ via, onDown }).then(result => {
            setBusy(false);
            setOutcome(result);
          });
        }}
        onDiscard={() => {
          setVia(machine.via);
          setOnDown(machine.onDown);
          setOutcome(null);
        }}
      />
    </SetupSection>
  );
}
