import { describe, expect, test } from 'bun:test';
import { composeLogins } from '../../../daemon/features/compose.ts';
import { built, type LoginsContext, type LoginsFeature } from '../../../daemon/features/types.ts';

const context = { late: {} } as unknown as LoginsContext;
const handler = (async () => ({ status: 200 })) as never;
const feature = (id: string, register: LoginsFeature['register']): LoginsFeature => ({ id, register });

describe('composeLogins', () => {
  test('merges every feature’s sections and refuses a key two features both serve', () => {
    const composed = composeLogins(
      [
        feature('a', () => ({
          routes: { 'GET /a': handler },
          port: { list: handler },
          hooks: { 'logins:proxy': {} as never },
        })),
        feature('b', () => ({ routes: { 'GET /b': handler }, provides: { loginChanges: {} as never } })),
        feature('quiet', () => undefined),
      ],
      context,
    );
    expect(Object.keys(composed.routes)).toEqual(['GET /a', 'GET /b']);
    expect(Object.keys(composed.port)).toEqual(['list']);
    expect(Object.keys(composed.hooks)).toEqual(['logins:proxy']);
    expect(Object.keys(composed.provides)).toEqual(['loginChanges']);

    const twice = (sections: Partial<ReturnType<LoginsFeature['register']> & object>) => () =>
      composeLogins([feature('a', () => sections), feature('b', () => sections)], context);
    expect(twice({ routes: { 'GET /x': handler } })).toThrow('the features a and b both serve route GET /x');
    expect(twice({ port: { list: handler } })).toThrow('both serve port member list');
    expect(twice({ hooks: { 'logins:proxy': {} as never } })).toThrow('both serve hook logins:proxy');
    expect(twice({ provides: { loginChanges: {} as never } })).toThrow('both serve provided port loginChanges');
    expect(() => composeLogins([feature('a', () => undefined), feature('a', () => undefined)], context)).toThrow(
      'two features are called a',
    );
  });

  test('registers in the order given, and a feature reads what an earlier one assigned', () => {
    const order: string[] = [];
    composeLogins(
      [
        feature('owner', f => {
          order.push('owner');
          f.late.view = async () => undefined;
          return undefined;
        }),
        feature('reader', f => {
          order.push(`reader sees ${String(built(f.late.view, 'login view') !== undefined)}`);
          return undefined;
        }),
      ],
      { late: {} } as unknown as LoginsContext,
    );
    expect(order).toEqual(['owner', 'reader sees true']);
  });

  test('a value nobody built is refused loudly, naming it', () => {
    expect(() => built(undefined, 'credentials service')).toThrow(
      'logins: the credentials service was read before any feature built it',
    );
  });
});
