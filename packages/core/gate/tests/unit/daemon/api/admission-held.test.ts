import { describe, expect, test } from 'bun:test';
import type { HolderId, ScopedRoute } from '@ferretry/kernel/contract';
import { HELD_ROUTES } from '../../../../daemon/lib/api/held-devices.ts';
import {
  admit as admitCall,
  declaredRoutes,
  descriptor,
  request,
  type RequestOptions,
  type World,
  world,
} from '../support.ts';

/**
 * The held gate: a device held to tags reaches the short list `HELD_ROUTES` and nothing else, and of ferrets only those a
 * person gave one of its tags. Everything in doubt is a no.
 */

const PHONE = 'guest-phone';
const id = (name: string): HolderId => name as HolderId;
const OFF = '403 device_held';
const NO_FERRET = '404 not-found';

/** A world with an unlocked device held to `garden`, ferret `fa` with that tag from the machine, `fb` with another. */
function heldWorld(heldTo: readonly string[] = ['garden']): World {
  const w = world();
  w.enrol(PHONE);
  w.devices.hold(id(PHONE), heldTo);
  w.ferrets.tags.set('fa', [{ tag: 'garden' }]);
  w.ferrets.tags.set('fb', [{ tag: 'kitchen' }]);
  return w;
}

const admit = (w: World, route: ScopedRoute, options: RequestOptions = {}) =>
  admitCall(w, route, { device: PHONE, ...options });

const ROWS = 'GET /v1/ferrets/:ferretId/conversation-rows';
const rows = descriptor({ path: '/v1/ferrets/:ferretId/conversation-rows' });
const readsChat = (w: World, ferret: string): string =>
  admit(w, rows, { path: `/v1/ferrets/${ferret}/conversation-rows` }).outcome;

describe('a device held to tags', () => {
  test('of every route the shipped manifests declare, it reaches the list alone, and there only its ferrets', async () => {
    const declared = await declaredRoutes();
    expect(Object.keys(HELD_ROUTES).filter(key => !declared.has(key))).toEqual([]);
    const w = heldWorld();
    const asked = (route: ScopedRoute, ferret: string): string =>
      admit(w, route, { path: route.path.replace(':ferretId', ferret).replaceAll(/:\w+/gu, 'x') }).outcome;
    const wrong: string[] = [];
    for (const [key, route] of declared) {
      const row = HELD_ROUTES[key];
      const wanted =
        row === undefined ? [OFF, OFF] : row.kind === 'open' ? ['admitted', 'admitted'] : ['admitted', NO_FERRET];
      // A route only another kind of caller may use is refused before anything is asked of the device.
      const got = [asked(route, 'fa'), asked(route, 'fb')];
      const refusedEarlier = row === undefined && got.every(each => each !== 'admitted' && each.startsWith('40'));
      if (!refusedEarlier && JSON.stringify(got) !== JSON.stringify(wanted)) wrong.push(`${key}: ${got.join(', ')}`);
    }
    expect(wrong).toEqual([]);
    expect(declared.size).toBeGreaterThan(900);
  });

  // An item, a request and a task take a device's word for the owner's own ('device:' is the owner there). That is true only
  // while a device held to tags has no such door: whoever opens one has to tell the two apart in that part first.
  test('it cannot say a word on an item, a request or a task, for there every device counts as the owner', async () => {
    const w = heldWorld();
    const doors = [...(await declaredRoutes())].filter(([key]) =>
      /^(?:POST|PUT|PATCH|DELETE) .*\/(?:agendas?|requests|questions|answer|board)(?:\/|$)/u.test(key),
    );
    const keys = doors.map(([key]) => key);
    expect(keys).toContain('POST /v1/agendas/:id/answer');
    expect(keys).toContain('POST /v1/ferrets/:ferretId/answer');
    expect(keys).toContain('POST /v1/board/tasks/:taskId/answer');
    const open = doors.filter(
      ([, route]) =>
        admit(w, route, { path: route.path.replace(':ferretId', 'fa').replaceAll(/:\w+/gu, 'x') }).outcome === 'admitted',
    );
    expect(open.map(([key]) => key)).toEqual([]);
  });

  test('every row names what a call may carry: each path parameter, and a ferret for a ferret’s row alone', () => {
    for (const [key, row] of Object.entries(HELD_ROUTES)) {
      const parameters = [...key.matchAll(/:(\w+)/gu)].map(match => match[1]);
      expect([key, parameters.filter(name => name !== 'ferretId')]).toEqual([key, Object.keys(row.path ?? {})]);
      expect([key, parameters.includes('ferretId')]).toEqual([key, row.kind === 'ferret']);
    }
  });

  test('a query word its row does not name is refused, one it names is not', () => {
    const w = heldWorld();
    const asked = (word: string): string => {
      const call = {
        ...request({ method: 'GET', path: '/v1/ferrets/fa/conversation-rows', device: PHONE }),
        query: new Map([[word, ['1']]]),
      };
      const decision = w.gate.admit({
        table: 'route',
        descriptor: rows,
        request: call,
        params: new Map([['ferretId', 'fa']]),
      });
      return decision.outcome;
    };
    expect(['max', 'before'].map(asked)).toEqual(['admitted', 'admitted']);
    expect(['ferret', 'path', '__proto__', 'constructor'].map(asked)).toEqual([
      'refused',
      'refused',
      'refused',
      'refused',
    ]);
  });

  test('an untagged ferret answers in the very words of one that does not exist', () => {
    const w = heldWorld();
    const body = (ferret: string): string => {
      const { decision } = admit(w, rows, { path: `/v1/ferrets/${ferret}/conversation-rows` });
      return decision.outcome === 'refused' ? String(decision.response.body).replaceAll(ferret, 'X') : 'admitted';
    };
    expect(body('fb')).toBe(body('nobody'));
    expect(body('fb')).toContain('no ferret X');
  });

  test('only a person’s tag opens, and none set by a device that is held itself or is not paired any more', () => {
    const w = heldWorld();
    w.enrol('owner-phone');
    const by = (device: string): string => {
      w.ferrets.tags.set('fc', [{ tag: 'garden', device }]);
      return readsChat(w, 'fc');
    };
    expect(by('owner-phone')).toBe('admitted');
    expect(by(PHONE)).toBe(NO_FERRET);
    expect(by('never-paired')).toBe(NO_FERRET);
    w.devices.revoke(id('owner-phone'));
    expect(by('owner-phone')).toBe(NO_FERRET);
    w.enrolWorker('rig');
    expect(by('rig')).toBe(NO_FERRET);
  });

  test('a tag that goes, a list of tags that is empty, and tags nobody can read all shut it', () => {
    const w = heldWorld();
    expect(readsChat(w, 'fa')).toBe('admitted');
    w.ferrets.tags.delete('fa');
    expect(readsChat(w, 'fa')).toBe(NO_FERRET);
    expect(readsChat(heldWorld([]), 'fa')).toBe(NO_FERRET);
    const broken = heldWorld();
    broken.ferrets.tagsByPeople = () => {
      throw new Error('FIXTURE unreadable');
    };
    expect(readsChat(broken, 'fa')).toBe(NO_FERRET);
  });

  test('it still has to unlock, and its record cannot give it more than the fleet to use', () => {
    const w = world();
    w.enrol(PHONE, undefined, false);
    w.devices.hold(id(PHONE), ['garden']);
    w.ferrets.tags.set('fa', [{ tag: 'garden' }]);
    expect(readsChat(w, 'fa')).toBe('401 unlock_required');
    const free = heldWorld();
    const terminal = descriptor({ path: rows.path, capability: { capability: 'terminal', axis: 'use' } as never });
    const at = { path: '/v1/ferrets/fa/conversation-rows' };
    expect(admit(free, terminal, at).outcome).not.toBe('admitted');
    free.devices.hold(id(PHONE));
    expect(admit(free, terminal, at).outcome).toBe('admitted');
  });

  test('a hold put on a connected device ends what it has open, at once', () => {
    const w = world();
    w.enrol(PHONE);
    const live = descriptor({ path: '/v1/live' });
    const { call, outcome } = admit(w, live);
    expect(outcome).toBe('admitted');
    let told = 0;
    w.gate.watch(() => {
      told += 1;
    });
    expect(w.gate.readmit(call, live)).toBe(true);
    w.devices.hold(id(PHONE), ['garden']);
    expect(told).toBeGreaterThan(0);
    expect(w.gate.readmit(call, live)).toBe(false);
  });

  test('a handler is told that a guest calls, by the person’s word for the device; for every other caller it is told nothing', () => {
    const w = heldWorld();
    const guest = (): unknown => {
      const { decision } = admit(w, rows, { path: '/v1/ferrets/fa/conversation-rows' });
      return decision.outcome === 'admitted' ? decision.standing.guest : 'refused';
    };
    expect(guest()).toEqual({ device: 'a guest’s phone' });
    w.devices.hold(id(PHONE));
    expect(guest()).toBeUndefined();
  });

  test('it is shown no plugin, and a device held to nothing is judged as before', () => {
    const w = heldWorld();
    const call = request({ path: '/v1/plugins', device: PHONE });
    const entry = { id: 'x' } as never;
    expect(w.gate.inventory(call, [entry], { routes: [], sockets: [] } as never)).toEqual([]);
    w.devices.hold(id(PHONE));
    expect(readsChat(w, 'fb')).toBe('admitted');
    expect(ROWS in HELD_ROUTES).toBe(true);
  });
});
