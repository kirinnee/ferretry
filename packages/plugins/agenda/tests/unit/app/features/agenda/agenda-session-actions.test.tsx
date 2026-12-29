import { afterEach, describe, expect, it } from 'bun:test';
import {
  AgendaModeSwitch,
  useAgendaSessionActions,
} from '../../../../../app/features/agenda/agenda-session-actions.tsx';
import { createAgendaModePanel } from '../../../../../app/views/agenda-mode-panel.tsx';
import type { AgendaRuntime } from '../../../../../app/lib/agenda-runtime.ts';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { patchSessionAgenda } from '../../../../../app/lib/agenda-api.ts';
import type { AgendaCall } from '../../../../../app/lib/agenda-call.ts';
import { forgetPageLines, type Mounted, mount, must, pageSays } from '@ferretry/app/testing';
import { click, textOf, waitFor } from '../../../../support/app/learning-dom.ts';
import { callFromFetch } from '../../../../support/app/call-from-fetch.ts';

const FERRET = 'session-hadi';

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

/** An in-memory daemon answering Agenda's agenda-mode routes, or the refusal a test queued. */
function fakeDaemon(initially = false) {
  const calls: Call[] = [];
  const refusals: Array<{ readonly status: number; readonly body: unknown }> = [];
  let enabled = initially;
  /** Answers of another version: the switch does its work and this app cannot read what it says. */
  const odd = { answer: false, reading: false };
  const client = callFromFetch(async (input, init) => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const body: unknown = init.body === undefined ? null : JSON.parse(String(init.body));
    calls.push({ method, path: url.pathname, body });
    if (method === 'GET' && odd.reading) return Response.json({ mode: 7 });
    if (method === 'GET')
      return Response.json({ enabled, restartRequired: false, note: `Agenda mode is ${enabled ? 'on' : 'off'}.` });
    const refusal = refusals.shift();
    if (refusal !== undefined) return Response.json(refusal.body, { status: refusal.status });
    enabled = (body as { enabled: boolean }).enabled;
    if (odd.answer) return Response.json({ enabled: 'perhaps' });
    return Response.json({
      ferret: FERRET,
      enabled,
      restartRequired: false,
      note: `Agenda mode is ${enabled ? 'on' : 'off'}, from your next message on.`,
    });
  });
  return { calls, refusals, odd, client };
}

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetPageLines();
});

function Page({
  client,
  canControl,
  failures,
}: {
  readonly client: AgendaCall;
  readonly canControl: boolean;
  readonly failures?: string[];
}) {
  const actions = useAgendaSessionActions({ client });
  return (
    <AgendaModeSwitch
      actions={actions}
      ferret={FERRET}
      canControl={canControl}
      {...(failures === undefined ? {} : { onFailure: (sentence: string) => failures.push(sentence) })}
    />
  );
}

const row = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-session-action-item="agenda"]');
const toggleOf = (root: HTMLElement) => must(row(root)?.querySelector('input[role="switch"]'), 'agenda switch');

describe('Agenda mode in a ferret’s toolbar', () => {
  it('reads a ferret that is off as off, switches it on for the next launch, and says so', async () => {
    const daemon = fakeDaemon();
    const failures: string[] = [];
    mounted = await mount(<Page client={daemon.client} canControl failures={failures} />);
    const root = mounted.container;
    await waitFor(() => toggleOf(root).getAttribute('aria-checked') === 'false' && textOf(root).includes('Off'), 'off');
    expect(daemon.calls).toEqual([{ method: 'GET', path: `/v1/ferrets/${FERRET}/agenda-mode`, body: null }]);
    await click(toggleOf(root));
    await waitFor(() => pageSays('answer').join().includes('from your next message on'), 'the note');
    expect(daemon.calls.slice(1)).toEqual([
      { method: 'PATCH', path: `/v1/ferrets/${FERRET}/agenda-mode`, body: { enabled: true } },
    ]);
    // The daemon's answer wins, so the switch does not flip back.
    await waitFor(() => toggleOf(root).getAttribute('aria-checked') === 'true', 'the switch to read on');

    daemon.refusals.push({ status: 403, body: { error: 'operator access is closed', code: 'forbidden' } });
    await click(toggleOf(root));
    await waitFor(() => failures.length === 1, 'the failure');
    expect(failures[0]).toContain('operator access is closed');
  });

  it('says a refusal on the page when the toolbar has no failure line', async () => {
    const daemon = fakeDaemon(true);
    daemon.refusals.push({ status: 403, body: { error: 'operator access is closed', code: 'forbidden' } });
    mounted = await mount(<Page client={daemon.client} canControl />);
    const root = mounted.container;
    await waitFor(() => toggleOf(root).getAttribute('aria-checked') === 'true', 'on');
    await click(toggleOf(root));
    await waitFor(() => pageSays('refused').length === 1, 'the refusal');
    expect(pageSays('refused')).toEqual(['A ferret’s Agenda mode was not switched: operator access is closed']);
  });

  it('looks again after an answer it cannot read: it is on, so the page says so and shows no raw list', async () => {
    const daemon = fakeDaemon();
    daemon.odd.answer = true;
    mounted = await mount(<Page client={daemon.client} canControl />);
    const root = mounted.container;
    await waitFor(() => toggleOf(root).getAttribute('aria-checked') === 'false', 'off');
    await click(toggleOf(root));
    await waitFor(() => pageSays().length === 1, 'the line');
    expect(pageSays('answer')).toEqual(['A ferret: Agenda mode is on.']);
    await waitFor(() => toggleOf(root).getAttribute('aria-checked') === 'true', 'on');
  });

  it('says that it is not sure when the second look cannot be read either, on the page and in a failure line', async () => {
    for (const failures of [undefined, [] as string[]]) {
      const daemon = fakeDaemon();
      mounted = await mount(
        <Page client={daemon.client} canControl {...(failures === undefined ? {} : { failures })} />,
      );
      const root = mounted.container;
      await waitFor(() => toggleOf(root).getAttribute('aria-checked') === 'false', 'off');
      daemon.odd.answer = true;
      daemon.odd.reading = true;
      await click(toggleOf(root));
      const says = 'It is not sure whether Agenda mode was switched. Look again before you press it.';
      await waitFor(() => (failures ?? pageSays('refused')).length === 1, 'the line');
      expect(failures ?? pageSays('refused')).toEqual([failures === undefined ? `A ferret: ${says}` : says]);
      expect(toggleOf(root).getAttribute('aria-checked')).toBe('false');
      await mounted.unmount();
      mounted = undefined;
      forgetPageLines();
    }
  });

  it('offers nothing to a reader who cannot control this ferret, and reads nothing for one', async () => {
    const daemon = fakeDaemon();
    mounted = await mount(<Page client={daemon.client} canControl={false} />);
    expect(row(mounted.container)).toBeNull();
    expect(daemon.calls).toEqual([]);
  });

  it('the toolbar panel itself draws the daemon’s note and a refusal (it has no failure line)', async () => {
    const daemon = fakeDaemon();
    const Panel = createAgendaModePanel({ client: daemon.client } as unknown as AgendaRuntime);
    mounted = await mount(<Panel {...({ subject: FERRET } as unknown as PanelProps)} />);
    const root = mounted.container;
    await waitFor(() => toggleOf(root).getAttribute('aria-checked') === 'false', 'off');
    await click(toggleOf(root));
    await waitFor(() => pageSays('answer').join().includes('from your next message on'), 'the note');
    daemon.refusals.push({ status: 403, body: { error: 'operator access is closed', code: 'forbidden' } });
    await click(toggleOf(root));
    await waitFor(() => pageSays('refused').length === 1, 'the refusal');
    expect(pageSays('refused')).toEqual(['A ferret’s Agenda mode was not switched: operator access is closed']);
  });

  it('leaves the switch off and says so when the ferret’s mode cannot be read, and looks again when asked', async () => {
    const calls: string[] = [];
    let down = true;
    let held: Promise<void> | undefined;
    const client = callFromFetch(async (input, init) => {
      calls.push(`${init.method ?? 'GET'} ${new URL(input).pathname}`);
      await held;
      return down
        ? Response.json({ error: 'down' }, { status: 503 })
        : Response.json({ enabled: true, restartRequired: false, note: 'Agenda mode is on.' });
    });
    mounted = await mount(<Page client={client} canControl />);
    const root = mounted.container;
    const again = () => root.querySelector<HTMLButtonElement>('button');
    await waitFor(() => again() !== null, 'the way to look again');
    expect(calls).toHaveLength(1);
    expect(toggleOf(root).hasAttribute('disabled')).toBe(true);
    expect(textOf(root)).toContain('Could not read it');
    expect(textOf(root)).not.toContain('On');
    expect(pageSays()).toEqual([]);
    // While it reads the button stays and says that it works; a look that fails again frees it.
    const late = Promise.withResolvers<void>();
    held = late.promise;
    await click(must(again(), 'Try again'));
    expect(again()?.getAttribute('aria-busy')).toBe('true');
    late.resolve();
    await waitFor(() => again()?.getAttribute('aria-busy') !== 'true', 'the button to be free again');
    expect([calls.length, toggleOf(root).hasAttribute('disabled')]).toEqual([2, true]);
    down = false;
    await click(must(again(), 'Try again'));
    await waitFor(() => toggleOf(root).getAttribute('aria-checked') === 'true', 'the switch to read on');
    expect(again()).toBeNull();
  });

  it('says HTTP when a refusal carries no words', async () => {
    const bare = callFromFetch(async () => new Response('not json', { status: 502 }));
    const refused = await patchSessionAgenda(bare, FERRET, true).catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 502, message: 'HTTP 502' });
  });
});
