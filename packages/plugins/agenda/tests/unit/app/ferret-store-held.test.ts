/**
 * THE INBOX'S FERRET LIST IS A HELD READ: `GET /v1/ferrets` is `keep: true`, so the device keeps the list it last
 * answered and the next page load asks "has it changed?" with that tag. A `304` keeps the rows; a `200` replaces them.
 */
import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import type { AgendaCall } from '../../../app/lib/agenda-call.ts';
import { AgendaRollupStore } from '../../../app/lib/agenda-rollup.ts';
import { AgendaFerretStore } from '../../../app/lib/ferret-store.ts';
import { daemonConnection } from '../../../app/shell.ts';
import { listClock } from '../../support/app/list-clock.ts';

const daemon = daemonConnection({ daemonId: 'daemon-a' });
const tagOf = (value: unknown): string => `"${createHash('sha256').update(JSON.stringify(value)).digest('base64url')}"`;

/** A device (one held store that outlives a page) and a daemon that tags its ferret list and answers `304` to that tag. */
const world = () => {
  const store = memoryHeldStore({ now: () => 1_000 });
  const daemonSide = {
    ferrets: [{ id: 'f1', title: 'Fix it', state: 'idle' }] as unknown[],
    asked: [] as { route: string; ifNoneMatch: string | undefined; status: number }[],
  };
  const client = (): AgendaCall => ({
    call: (async (route: string) => {
      daemonSide.asked.push({ route, ifNoneMatch: undefined, status: 200 });
      if (route === 'GET /v1/ferrets') return daemonSide.ferrets;
      return { sessions: [] };
    }) as AgendaCall['call'],
    heldStore: store,
    keeps: () => true,
    conditional: (async (route: string, _params: unknown, init?: { ifNoneMatch?: string }) => {
      const body = route === 'GET /v1/ferrets' ? daemonSide.ferrets : { sessions: [] };
      const etag = tagOf(body);
      const status = init?.ifNoneMatch === etag ? 304 : 200;
      daemonSide.asked.push({ route, ifNoneMatch: init?.ifNoneMatch, status });
      return status === 304 ? { status, etag } : { status, etag, body };
    }) as AgendaCall['conditional'],
  });
  /** One page load: a new client and a new inbox store over the same device. */
  const load = async () => {
    const pageClient = client();
    const clock = listClock();
    const inbox = new AgendaFerretStore(pageClient, daemon, new AgendaRollupStore(pageClient), clock.environment);
    inbox.subscribe(() => undefined);
    await clock.advance(0);
    const ids = () =>
      inbox
        .getSnapshot()
        .daemons.get(daemon.daemonId)
        ?.sessions?.map(each => each.config.id);
    return { inbox, clock, ids };
  };
  const listReads = () => daemonSide.asked.filter(each => each.route === 'GET /v1/ferrets');
  return { daemonSide, load, listReads };
};

describe('AgendaFerretStore: the ferret list is a held read', () => {
  it('a reload asks with the tag the device holds, and a 304 keeps the rows', async () => {
    const w = world();
    const first = await w.load();
    expect(first.ids()).toEqual(['f1']);
    const second = await w.load();
    const reads = w.listReads();
    expect(reads.at(-1)?.ifNoneMatch).toBe(tagOf(w.daemonSide.ferrets));
    expect(reads.at(-1)?.status).toBe(304);
    expect(second.ids()).toEqual(['f1']);
  });

  it('a list that changed between the loads is read whole and replaces the rows', async () => {
    const w = world();
    await w.load();
    w.daemonSide.ferrets = [{ id: 'f2', title: 'New', state: 'idle' }];
    const second = await w.load();
    expect(w.listReads().at(-1)?.status).toBe(200);
    expect(second.ids()).toEqual(['f2']);
  });

  it('a ferret that changed during the page re-reads with the tag: unchanged costs a 304', async () => {
    const w = world();
    const page = await w.load();
    page.inbox.ferretChanged();
    await page.clock.advance(2_000);
    expect(w.listReads().at(-1)).toMatchObject({ ifNoneMatch: tagOf(w.daemonSide.ferrets), status: 304 });
    expect(page.ids()).toEqual(['f1']);
  });
});
