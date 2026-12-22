import { expect, it } from 'bun:test';
import { SessionInput } from '../../../daemon/target/lib/session-input.ts';
import { IsolatedWorlds } from '../../../daemon/target/lib/input-worlds.ts';
import { observeInputFields } from '../../../daemon/target/lib/fields.ts';
import { FakeWorld } from '../../support/page-world.ts';

async function prepared() {
  const world = new FakeWorld();
  world.element('#pw', 12, ['type', 'password']);
  const seen = await observeInputFields(world.subject, [{ id: 'pw', target: { kind: 'selector', selector: '#pw' } }]);
  if (!seen.ok) throw new Error('fixture not observed');
  const expected = { ...seen.facts, sessionAccount: 'octo' };
  const worlds = new IsolatedWorlds();
  const session = world.session('page-target');
  return { world, expected, worlds, session };
}

it('keeps owner-typed and grant writes on their existing path', async () => {
  const w = await prepared();
  const { sessionAccount: _account, ...expected } = w.expected;
  expect(await SessionInput.bind(w.world.subject, expected, w.worlds)).toBeUndefined();
});

it('refuses a document that cannot be pinned in the trusted world', async () => {
  const w = await prepared();
  const send = w.session.send.bind(w.session);
  w.session.send = async (method, params = {}) =>
    method === 'Runtime.evaluate' && params.expression === 'document' ? { result: {} } : await send(method, params);
  await expect(SessionInput.bind(w.world.subject, w.expected, w.worlds)).rejects.toThrow();
});

it('refuses an out-of-process session before sending any credential action', async () => {
  const w = await prepared();
  const bound = await SessionInput.bind(w.world.subject, w.expected, w.worlds);
  const other = {
    send: async () => {
      throw new Error('must not reach another session');
    },
  };
  expect(await bound?.perform(other, { objectId: 'field', rootContextId: 1, contextId: 1 }, 'fixture-value')).toBe(
    'refused',
  );
  expect(await bound?.perform(w.session, { objectId: 'field', rootContextId: 1, contextId: 2 }, 'fixture-value')).toBe(
    'refused',
  );
});

for (const reply of ['acted', 'refused', 'uncertain', 'malformed', 'transport-error'])
  for (const submit of [false, true])
    it(`bounds ${submit ? 'submission' : 'insertion'} reply ${reply} without exposing a value`, async () => {
      const w = await prepared();
      const bound = await SessionInput.bind(w.world.subject, w.expected, w.worlds);
      const trusted = await w.worlds.resolve(w.session, 12);
      const send = w.session.send.bind(w.session);
      w.session.send = async (method, params = {}) => {
        if (method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('session-bound')) {
          expect(params.objectId).toBe(trusted.objectId);
          expect(params.functionDeclaration).not.toContain('fixture-value');
          expect(params.functionDeclaration).not.toContain('await ');
          expect(params.arguments).toEqual([
            { objectId: 'doc-0' },
            { value: w.expected.origin },
            ...(submit ? [] : [{ value: 'fixture-value' }]),
          ]);
          if (reply === 'transport-error') throw new Error('fixture-value');
          return { result: { value: reply } };
        }
        return await send(method, params);
      };
      expect(await bound?.perform(w.session, trusted, submit ? undefined : 'fixture-value')).toBe(
        reply === 'acted' || reply === 'refused' ? reply : 'uncertain',
      );
    });

it('keeps the approved account in the facts the worker remembers a typed value from, so masking still runs before the write', async () => {
  const { BrowserInputFactsSchema } = await import('../../../daemon/target/lib/contracts.ts');
  const w = await prepared();
  const parsed = BrowserInputFactsSchema.safeParse(w.expected);
  expect(parsed.success).toBe(true);
  expect(parsed.success && parsed.data.sessionAccount).toBe('octo');
  expect(parsed.success && parsed.data.kind).toBe('page');
});
