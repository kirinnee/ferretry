import { expect, test } from 'bun:test';
import { FULL_DEVICE_GRANTS, LIMITED_DEVICE_GRANTS, NO_DEVICE_GRANTS } from '../../../contract/index.ts';
import { admit, declaredRoute, FERRET_TOKEN, local, world } from './support.ts';

/**
 * Joining two tasks, and taking that back, are writes of the Board like the others: a move and a drop. Whoever may do those may do these, and nobody
 * else, over the REAL `GateAdmission` and the routes as the shipped manifest declares them. What a move of a device that only reads and chats
 * never does (start a ferret) is the Board's own rule (`join-from-a-device.test.ts` there).
 */
const MOVE = 'POST /v1/board/tasks/:taskId/stage';
const DROP = 'POST /v1/board/tasks/:taskId';

for (const key of ['POST /v1/board/tasks/:taskId/merge', 'POST /v1/board/tasks/:taskId/merge/undo'])
  test(`${key}: the same callers are let in as at a move and a drop, and no others`, async () => {
    const outcomes = async (of: string) => {
      const [w, route] = [world(), await declaredRoute(of)];
      w.enrol('full', FULL_DEVICE_GRANTS);
      w.enrol('limited', LIMITED_DEVICE_GRANTS);
      w.enrol('none', NO_DEVICE_GRANTS);
      w.enrol('locked', FULL_DEVICE_GRANTS, false);
      return {
        asks: [route.capability, route.minimum, route.caller],
        full: admit(w, route, { device: 'full' }).outcome,
        limited: admit(w, route, { device: 'limited' }).outcome,
        none: admit(w, route, { device: 'none' }).outcome,
        locked: admit(w, route, { device: 'locked' }).outcome,
        ferret: admit(w, route, { bearer: FERRET_TOKEN, arrival: local(true) }).outcome,
        nobody: admit(w, route, {}).outcome,
      };
    };
    const join = await outcomes(key);
    expect(join).toEqual(await outcomes(MOVE));
    expect(join).toEqual(await outcomes(DROP));
    expect(join).toMatchObject({ full: 'admitted', limited: 'admitted', ferret: 'admitted' });
    for (const out of [join.none, join.locked, join.nobody]) expect(out).toMatch(/^40[13]/u);
  });
