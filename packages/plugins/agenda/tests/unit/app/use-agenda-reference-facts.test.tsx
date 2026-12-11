/**
 * THE FACTS AGENDA'S REFERENCE PROOFS READ, for one machine: its ferret names, its client and Ferrets' `ferrets.file-open` —
 * narrowed, so a missing hook or a value of another shape is no opener.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, WithAppHooks } from '@ferretry/app/testing';
import { FERRETS_FILE_OPEN_HOOK } from '@ferretry/core-ferrets/contract';
import { useAgendaReferenceFacts } from '../../../app/hooks/use-agenda-reference-facts.ts';
import type { AgendaFerretReferences, AgendaReferenceFacts } from '../../../app/lib/agenda-references.ts';
import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import type { FerretName } from '../../../app/lib/ferret-names.ts';
import { daemonConnection } from '../../../app/shell.ts';

ensureDom();

let view: Mounted | null = null;
const seen: AgendaReferenceFacts[] = [];
afterEach(async () => {
  await view?.unmount();
  view = null;
  seen.length = 0;
});

const connection = daemonConnection({ daemonId: 'd1' });
const noop = (): void => undefined;
const ferret: AgendaFerretReferences = { id: 'f1', showFiles: noop };
const name = (handle: string, status: string, cwd: string): FerretName => ({ callsign: handle, handle, status, cwd });

/** A names store whose snapshot is a new value on every update, as the real one is. */
const live = (initial: ReadonlyMap<string, FerretName>) => {
  const listeners = new Set<() => void>();
  let snapshot = initial;
  const runtime = {
    connection,
    client: { call: async () => undefined },
    names: {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => snapshot,
    },
  } as unknown as AgendaRuntime;
  const set = async (rows: ReadonlyArray<readonly [string, string, string, string]>) => {
    snapshot = new Map(rows.map(([id, handle, status, cwd]) => [id, name(handle, status, cwd)]));
    await interact(async () => {
      for (const listener of listeners) listener();
    });
  };
  return { runtime, set };
};

function Probe({ runtime, own }: { readonly runtime: AgendaRuntime; readonly own?: AgendaFerretReferences }) {
  seen.push(useAgendaReferenceFacts(runtime, noop, own));
  return null;
}

const draw = async (provided: Record<string, unknown>, runtime: AgendaRuntime, own?: AgendaFerretReferences) => {
  view = await mount(
    <WithAppHooks provided={provided}>
      <Probe runtime={runtime} {...(own === undefined ? {} : { own })} />
    </WithAppHooks>,
  );
  await interact(async () => undefined);
  return seen.at(-1) as AgendaReferenceFacts;
};

describe('useAgendaReferenceFacts, as the names change', () => {
  test('keeps the very facts across working <-> idle, and builds new ones when a fact the proofs read changes', async () => {
    const { runtime, set } = live(new Map([['f1', name('aniya', 'working', '/repo')]]));
    await draw({}, runtime, ferret);
    const first = seen.at(-1) as AgendaReferenceFacts;
    await set([['f1', 'aniya', 'idle', '/repo']]);
    expect(seen.at(-1)).toBe(first);
    await set([
      ['f1', 'aniya', 'working', '/repo'],
      ['f2', 'kim', 'working', '/other'],
    ]);
    const grown = seen.at(-1) as AgendaReferenceFacts;
    expect(grown).not.toBe(first);
    await set([
      ['f1', 'aniya', 'stopped', '/repo'],
      ['f2', 'kim', 'working', '/other'],
    ]);
    expect((seen.at(-1) as AgendaReferenceFacts).names.get('f1')?.status).toBe('stopped');
  });
});

describe('useAgendaReferenceFacts', () => {
  test('hands over this machine’s names, its client and the opener Ferrets provides', async () => {
    const open = { open: () => true };
    const { runtime } = live(new Map([['f1', name('aniya', 'working', '/repo')]]));
    const facts = await draw({ [FERRETS_FILE_OPEN_HOOK]: open }, runtime, ferret);
    expect(facts.daemonId).toBe(connection.daemonId);
    expect([...facts.names.keys()]).toEqual(['f1']);
    expect(facts.fileOpen).toBe(open);
    expect(facts.ferret).toBe(ferret);
    expect(facts.client).toBe(runtime.client);
  });

  test('holds no opener without the hook or with a value of another shape, and no ferret on the machine-wide page', async () => {
    const { runtime } = live(new Map());
    const bare = await draw({}, runtime);
    expect(bare.names.size).toBe(0);
    expect(bare.fileOpen).toBeUndefined();
    expect(bare.ferret).toBeUndefined();
    await view?.unmount();
    view = null;
    const wrong = await draw({ [FERRETS_FILE_OPEN_HOOK]: { open: 'no' } }, runtime);
    expect(wrong.fileOpen).toBeUndefined();
  });
});
