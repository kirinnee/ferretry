/** The pages pick a login by what is left on it NOW: a reading this device remembers from an earlier opening picks nothing. */
import { expect, test } from 'bun:test';
import { useState } from 'react';
import { keepsAnswers } from '@ferretry/app/testing';
import { createMoveAccountPanel, createNewFerretAccountPanel } from '../../../app/views/account-picker-panels.tsx';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';
import { loginList, loginView, runtimeCatalog, runtimeView } from './support/picker.ts';

const HOUR = 3_600_000;
const NAMES = ['claude-studio', 'claude-night', 'claude-low'];
const feed = (night: number, low: number) => ({
  at: new Date().toISOString(),
  stale: false,
  accounts: [
    { agent: 'login-claude-studio', fiveHourPercent: 99, fiveHourResetAt: Date.now() + 3 * HOUR },
    { agent: 'login-claude-night', fiveHourPercent: night, fiveHourResetAt: Date.now() + 2 * HOUR },
    { agent: 'login-claude-low', fiveHourPercent: low, fiveHourResetAt: Date.now() + 2 * HOUR },
  ],
});
const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise(done => setImmediate(done));
};

for (const [page, make] of [
  ['Move', createMoveAccountPanel],
  ['New ferret', createNewFerretAccountPanel],
] as const)
  test(`${page} waits for the machine's own quota and picks the login with the most left now`, async () => {
    let answer = (): void => undefined;
    const gate = new Promise<void>(done => {
      answer = done;
    });
    const logins = NAMES.map(name => loginView(`login-${name}`, 'ready', { email: `${name}@example.test` }));
    const base = scripted(
      {
        'GET /v1/runtimes': runtimeCatalog(...NAMES.map(wrapper => runtimeView({ wrapper }))),
        'GET /v1/logins': loginList(...logins),
        'GET /v1/usage': async () => {
          await gate;
          return feed(95, 10);
        },
      },
      [],
    );
    const client = { ...base, subscribe: () => () => undefined } as never;
    await keepsAnswers(client as object)('GET /v1/usage', {}, feed(5, 60));
    const Panel = make(client) as unknown as (props: Record<string, unknown>) => React.ReactNode;
    const start = page === 'Move' ? 'claude-studio' : '';
    let chosen = start;
    function Page() {
      const [value, setValue] = useState(start);
      chosen = value;
      return (
        <Panel
          fallbackId="f"
          fallbackPlaceholder="x"
          labelId="l"
          noAccounts="none"
          subject="f1"
          value={value}
          {...(page === 'Move' ? { harness: 'claude-code' } : {})}
          onChosen={() => undefined}
          onValueChange={setValue}
        />
      );
    }
    const view = await mount(<Page />);
    await interact(turns);
    expect(chosen, 'nothing is picked by a reading from before').toBe(start);
    answer();
    await interact(turns);
    await interact(turns);
    expect(chosen).toBe('claude-low');
    await view.unmount();
  });
