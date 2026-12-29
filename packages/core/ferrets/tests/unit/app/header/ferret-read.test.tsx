import { afterEach, expect, it } from 'bun:test';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import { useFerret, useHeldFerret } from '../../../../app/lib/ferret-read.ts';
import { interact, type Mounted, mount } from '../support/dom.ts';
import { ferretSummary } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const Probe = ({ client, subject }: { readonly client: LiveFerretsClient; readonly subject: string | undefined }) => {
  const { read } = useFerret(client, subject);
  return (
    <p data-read>
      {read.kind === 'failed' ? `failed ${read.failure.status ?? 'no-status'}: ${read.failure.sentence}` : read.kind}
    </p>
  );
};

const answering = (answer: () => unknown): LiveFerretsClient =>
  ({
    call: async <Answer = unknown>(): Promise<Answer> => {
      const value = answer();
      if (value instanceof Error) throw value;
      if (typeof value === 'string' && value === 'throw-string') throw 'plain string refusal';
      return value as Answer;
    },
  }) as LiveFerretsClient;

const shown = async (client: LiveFerretsClient, ...subject: [string | undefined] | []): Promise<string> => {
  mounted = await mount(<Probe client={client} subject={subject.length === 0 ? 'a1' : subject[0]} />);
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
  return mounted.container.querySelector('[data-read]')?.textContent ?? '';
};

it('a ferret the daemon answers is ready', async () => {
  expect(await shown(answering(() => ferretSummary('a1')))).toBe('ready');
});

it('a refusal with a status is a failure that keeps the status and the daemon sentence', async () => {
  const refused = Object.assign(new Error('no such ferret'), { status: 404 });
  expect(await shown(answering(() => refused))).toBe('failed 404: no such ferret');
});

it('an answer the contract cannot read is a failure in a sentence a person can use, with no status', async () => {
  expect(await shown(answering(() => ({ not: 'a ferret' })))).toBe(
    'failed no-status: the daemon answered with something this page cannot read',
  );
});

it('a refusal that is not an Error is a failure carrying its text', async () => {
  expect(await shown(answering(() => 'throw-string'))).toBe('failed no-status: plain string refusal');
});

it('a read with no subject never calls the daemon and stays loading', async () => {
  let calls = 0;
  const client = answering(() => {
    calls += 1;
    return ferretSummary('a1');
  });
  expect(await shown(client, undefined)).toBe('loading');
  expect(calls).toBe(0);
});

for (const [status, kept] of [
  [503, true],
  [undefined, true],
  [404, false],
  [410, false],
] as const)
  it(`a re-read that fails with ${status ?? 'no status'} ${kept ? 'keeps' : 'lets go of'} a ferret whose surface holds a person's words`, async () => {
    let refused: Error | undefined;
    let changed: (change: unknown) => void = () => undefined;
    const client = {
      ...answering(() => refused ?? ferretSummary('a1')),
      subscribe: (_event: unknown, listener: (change: unknown) => void) => {
        changed = listener;
        return () => undefined;
      },
    } as unknown as LiveFerretsClient;
    const Held = () => <input data-held={useHeldFerret(client, 'a1').read.kind} />;
    mounted = await mount(<Held />);
    const kind = (): string | null | undefined =>
      mounted?.container.querySelector('[data-held]')?.getAttribute('data-held');
    const settle = () =>
      interact(async () => {
        for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
      });
    await settle();
    expect(kind()).toBe('ready');
    refused = Object.assign(new Error('no answer'), { status });
    await interact(() => changed({ ferret: 'a1' }));
    await settle();
    expect(kind()).toBe(kept ? 'ready' : 'failed');
  });
