/**
 * WHETHER THIS DEVICE MAY ANSWER here: a device whose access is limited may read every item and answer none, a No and a Later too, for the machine refuses
 * each by the one right of the route. It then gets no answer to press, and one sentence instead. Not known yet is no refusal.
 */

import { controlState, useViewPlace } from '@ferretry/app';
import { SESSION_AGENDA_ACT } from '../lib/agenda-wire.ts';

export const MAY_NOT_ANSWER = 'This device may not answer. Use another one.';

export const useMayAnswer = (): boolean => {
  const place = useViewPlace();
  return place === null || controlState(place.authorityOf(SESSION_AGENDA_ACT)).shown;
};
