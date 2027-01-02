/** A new number of a login is told with the word a sign-in is told with. Every page reads at it; the fleet is planned again for the sign-in alone. */
import { expect, setDefaultTimeout, test } from 'bun:test';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { endWorldsAfterEach, usedComputer } from '../support/boot-publish-world.ts';

setDefaultTimeout(60_000);
endWorldsAfterEach();

const ready = (checked: string): LoginView['status'] => ({
  word: 'ready',
  label: 'Ready',
  reason: 'access_current',
  explanation: `The key was current at ${checked}.`,
  lastCheckedAt: checked as never,
  lastCheckInconclusive: false,
});
const number = (usedPercent: number): Partial<LoginView> => ({
  status: ready(`2026-11-08T09:${String(usedPercent).padStart(2, '0')}:00.000Z`),
  usage: { fiveHour: { usedPercent }, weekly: {} },
});

test('ten new numbers of a login plan the fleet no more; its sign-out and its sign-in each plan it once', async () => {
  const it = await usedComputer();
  await it.loginSays('glm', number(10));
  const before = it.publishing.fromFiles;

  for (let percent = 11; percent <= 20; percent += 1) await it.loginSays('glm', number(percent));
  expect(it.publishing.fromFiles).toBe(before);

  await it.loginSays('glm', { status: { ...ready('2026-11-08T10:00:00.000Z'), word: 'needs_sign_in' } });
  expect(it.publishing.fromFiles).toBe(before + 1);
  await it.loginSays('glm', number(21));
  expect(it.publishing.fromFiles).toBe(before + 2);
});

test('a working login signed in again, maybe to another account, plans it once', async () => {
  const it = await usedComputer();
  await it.loginSays('glm', { ...number(10), signInCounter: 1 });
  const before = it.publishing.fromFiles;

  await it.loginSays('glm', { ...number(0), signInCounter: 2 });
  await it.loginSays('glm', number(1));

  expect(it.publishing.fromFiles).toBe(before + 1);
});

test('an edit plans it although nothing a login shows is another', async () => {
  const it = await usedComputer();
  const before = it.publishing.fromFiles;

  it.loginMoved();
  await it.quiet();

  expect(it.publishing.fromFiles).toBe(before + 1);
});
