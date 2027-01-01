import { createRoot } from 'react-dom/client';
import { RequestBody } from '../../../../../../app/src/shell/request-card.tsx';
import { workerAskKind } from '../../../../app/request/ask-kind.tsx';
import { MachinePanel } from '../../../../app/machine/machine-panel.tsx';
import { AddMachinePanel } from '../../../../app/machine/add-machine-panel.tsx';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view');
const now = Date.now();
const worker = { id: 'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA', name: 'office-box', user: 'deploy', reaches: 'The office network, the staging database' };
const ask = { ask: 'A1', ferret: 'mwillow1-0000000a', ferretName: 'willow', worker, connected: view !== 'away', minutes: 240, why: 'Read why the staging database is slow since this morning.', askedAt: now };
const row = (run: string, command: string[], end?: object) => ({ run, at: now - 60_000, ferret: ask.ferret, ferretName: 'willow', command, ...(end ? { end } : {}) });
const client = { call: async (route: string) => {
  if (route === 'GET /v1/worker-access') return { workers: view === 'plain' ? [] : [worker], asks: [ask], grants: view === 'plain' ? [] : [{ ferret: ask.ferret, ferretName: 'willow', worker: worker.id, workerName: worker.name, why: ask.why, since: now, until: now + 4 * 3_600_000 }] };
  if (route.includes('/commands')) return { rows: [row('run0000000000003', ['psql', '-c', 'select * from pg_stat_activity where state = \'active\'']), row('run0000000000002', ['mysql', '--password', '(hidden)'], { kind: 'ended', code: 1, dropped: 0 }), row('run0000000000001', ['uptime'], { kind: 'ended', code: 0, dropped: 0 })], more: false };
  if (route.includes('/press')) return { kind: 'number', number: 'number0000000001', worker };
  return { kind: 'refused', byWorker: true, sentence: 'office-box did not accept that passkey.' };
} } as never;
const key = { text: `fyk1_${'Ab3dEf9h'.repeat(24)}`, mark: '8F2C 11D0 A94E 77B3' };
const passkeys = () => ({ credentials: { get: async () => { throw Object.assign(new Error('The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy.'), { name: 'NotAllowedError' }); } } as never, origin: 'https://app.example', random: (n: number) => new Uint8Array(n), store: { read: () => (view === 'nokey' ? undefined : { id: 'x', key }), write: () => undefined } });
const [card] = await workerAskKind(client, passkeys).list({} as never);
const hooks = { onDone: () => undefined, onRefresh: () => undefined };
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-panel">
    {view === 'panel' || view === 'nokey' || view === 'plain' ? (
      <>
        <MachinePanel client={client} worker={worker.id} passkeys={passkeys} />
        <AddMachinePanel onYesFrom={() => undefined} passkeys={passkeys} />
      </>
    ) : (
      <RequestBody card={card as never} surface="window" {...hooks} />
    )}
  </main>,
);
