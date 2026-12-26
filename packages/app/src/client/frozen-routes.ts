/**
 * THE SIX ROUTES AN APP MAY CALL ON A MACHINE OF ANOTHER BUILD, where every other one is blocked (§9.6): the update door, and the passkey
 * it asks for. Without the passkey's four the door would ask for a proof the app is not allowed to give.
 *
 * THEIR FORMS ARE FROZEN: a request keeps the fields it has, an answer may only gain some. `frozen-routes.test.ts` holds every one as
 * literal JSON against the schemas of this build, so a change that would lock an older machine out fails there.
 */
export const FROZEN_ROUTES: ReadonlySet<string> = new Set([
  'GET /v1/update-door',
  'POST /v1/update-door',
  'POST /v1/unlock/options',
  'POST /v1/unlock',
  'POST /v1/step-up/options',
  'POST /v1/step-up',
]);
