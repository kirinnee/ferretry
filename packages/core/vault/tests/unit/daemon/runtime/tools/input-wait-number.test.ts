import { describe, it } from 'bun:test';
import { ferretStanding } from '@ferretry/core-gate/contract/testing';
import type { CallContext, FerretId } from '@ferretry/kernel/contract';
import should from 'should';
import { inputTools } from '../../../../../daemon/lib/runtime/tools/input-wait.ts';
import { SESSION } from '../../inputs/grant-fixtures.ts';
import { SUDO_RAISE, world } from '../../inputs/world.ts';

const callOf = (ferret: string): CallContext => ({ ...ferretStanding(ferret as FerretId) }) as unknown as CallContext;
const OTHER_FERRET = 'xxv6b4qw-00000001';

/**
 * What the two raising tools tell the ferret, in their own words (terminals' `terminal.request_input` and browsers'
 * `browser.request_input`): the request's own number, the terminal's with a leading ^. A ferret that took the number out of that
 * text must be able to wait on it.
 */
const TERMINAL_TEXT = (number: string): string =>
  `Asked the owner for the value (^${number}) for %terminal:dev. Wait with input.wait; do not type there yourself.`;
const BROWSER_TEXT = (number: string): string =>
  `Asked the owner for 1 value (${number}) for %browser:app. Wait with input.wait; do not type into those fields yourself.`;
/** Runs one wait and lets its own timer (the only one of that length) fire, since this world's timers are the test's. */
const waited = async (w: ReturnType<typeof world>, wait: () => Promise<{ text: string; isError?: boolean }>) => {
  const pending = wait();
  for (let tick = 0; tick < 20; tick += 1) {
    await Promise.resolve();
    for (const timer of w.timers.splice(0).filter(each => each.ms === WAIT_MS)) timer.fire();
  }
  return await pending;
};
const WAIT_MS = 100;
const numberIn = (text: string): string => /[0-9a-f]{32}/u.exec(text)?.[0] ?? '';

describe('the input_wait tool takes the request’s own number', () => {
  it('should answer for the number each raising tool names, with or without ^, and name the ^A id', async () => {
    const w = world();
    await w.service.raise(SESSION, SUDO_RAISE);
    const request = await w.pending();
    const tools = inputTools(w.service);

    for (const text of [TERMINAL_TEXT(request.id), BROWSER_TEXT(request.id)]) {
      for (const id of [numberIn(text), `^${numberIn(text)}`]) {
        const answer = await waited(w, () => tools.input_wait(callOf(SESSION), { id, timeoutMs: WAIT_MS }));

        should(answer.isError).not.equal(true);
        should(answer.text).containEql(`^${request.agendaItemId} is still waiting for the owner`);
      }
    }
  });

  it('should answer another ferret’s number, and a number nothing was raised with, exactly as an unknown one', async () => {
    const w = world();
    await w.service.raise(SESSION, SUDO_RAISE);
    const request = await w.pending();
    const tools = inputTools(w.service);

    const others = await tools.input_wait(callOf(OTHER_FERRET), { id: request.id, timeoutMs: WAIT_MS });
    const wrong = await tools.input_wait(callOf(SESSION), { id: 'f'.repeat(32), timeoutMs: WAIT_MS });
    const unknown = await tools.input_wait(callOf(OTHER_FERRET), { id: 'f'.repeat(32), timeoutMs: WAIT_MS });

    should([others.isError, wrong.isError, unknown.isError]).eql([true, true, true]);
    should(others.text.replace(request.id, 'N')).equal(unknown.text.replace('f'.repeat(32), 'N'));
    should(wrong.text.replace('f'.repeat(32), 'N')).equal(unknown.text.replace('f'.repeat(32), 'N'));
    should(others.text.includes(request.agendaItemId)).equal(false);
  });

  it('should still refuse what is neither a number nor an id', async () => {
    const w = world();
    const answer = await inputTools(w.service).input_wait(callOf(SESSION), { id: 'nonsense' });

    should(answer.isError).equal(true);
    should(answer.text).containEql('request number');
  });
});
