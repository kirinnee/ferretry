import { describe, expect, it } from 'bun:test';
import type { RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { RuntimeIdSchema } from '../../../contract/index.ts';
import { suffixedRuntimeName } from '../../../contract/derived-name.ts';
import { startByLabel } from '../../../daemon/lib/service/start-by-label.ts';

const row = (id: string, label?: string, login = 'l') => ({
  id: RuntimeIdSchema.parse(id),
  login,
  ...(label === undefined ? {} : { label }),
});

const noLogins = async () => ['l'];

function source(withCatalog = true) {
  const seen: string[] = [];
  const base: RuntimeStartSource = {
    login: async () => ({ ok: true }),
    resolve: async runtime => {
      seen.push(runtime);
      return { ok: true, harness: 'claude-code', login: 'l' };
    },
    defaultRuntime: async () => undefined,
    ...(withCatalog
      ? {
          catalog: async (runtime: string) => {
            seen.push(`catalog:${runtime}`);
            return undefined;
          },
        }
      : {}),
  };
  return { base, seen };
}

describe('a start by the name the owner gave', () => {
  const rows = [row('claude-you', 'GLM work'), row('work'), row('glm-two', 'work'), row('other', 'Other')];

  it('is read as the label when no runtime has that stored name, ignoring case', async () => {
    const { base, seen } = source();
    const start = startByLabel(base, async () => rows, noLogins);
    // The answer names the stored one, so a start records what never changes.
    expect(await start.resolve('OTHER', undefined, 'auto')).toMatchObject({ ok: true, runtime: 'other' });
    // Everything after that asks by the stored name alone, so a record never follows somebody else's label.
    await start.catalog?.('OTHER');
    expect(seen).toEqual(['other', 'catalog:OTHER']);
  });

  it('a stored name always wins over a label, and an unknown name stays as typed', async () => {
    const { base, seen } = source();
    const start = startByLabel(base, async () => rows, noLogins);
    expect(await start.resolve('work', undefined, undefined)).not.toHaveProperty('runtime');
    await start.resolve('nobody', undefined, undefined);
    expect(seen).toEqual(['work', 'nobody']);
  });

  it('a label that is the name of another login’s runtime in other case leaves the name as typed; its own is a label', async () => {
    const { base, seen } = source();
    await startByLabel(base, async () => [row('day'), row('night', 'Day', 'birch')], noLogins).resolve('Day');
    await startByLabel(base, async () => [row('day', 'Day'), row('night')], noLogins).resolve('Day');
    expect(seen).toEqual(['Day', 'day']);
  });

  it('a label two runtimes share, or a list that cannot be read, leaves the name as typed', async () => {
    const { base, seen } = source(false);
    const twice = startByLabel(base, async () => [row('a', 'Same'), row('b', 'same')], noLogins);
    await twice.resolve('SAME', undefined, undefined);
    const broken = startByLabel(
      base,
      async () => {
        throw new Error('no list');
      },
      noLogins,
    );
    await broken.resolve('x', undefined, undefined);
    expect(seen).toEqual(['SAME', 'x']);
    expect(twice.catalog).toBeUndefined();
    expect(
      await startByLabel(base, async () => rows, noLogins).resolve('GLM WORK', undefined, undefined),
    ).toMatchObject({
      runtime: 'claude-you',
    });
  });

  it('the name of a login’s own runtime is never read as the label of a runtime on another login', async () => {
    // `day` ended the runtime Ferretry made for amber, so no runtime has that stored name any more.
    const files = [row('day', undefined, 'amber'), row('night', 'amber', 'birch'), row('glm-work', 'glm', 'glm')];
    const logins = async () => ['amber', 'birch', 'glm'];
    const { base, seen } = source();
    const start = startByLabel(base, async () => files, logins);
    for (const typed of ['amber', 'Amber', 'glm']) await start.resolve(typed, undefined, undefined);
    expect(seen).toEqual(['amber', 'Amber', 'glm-work']);
    const upper = startByLabel(base, async () => [row('night', 'Amber', 'birch')], logins);
    await upper.resolve('amber', undefined, undefined);
    expect(seen.at(-1)).toBe('amber');
    // Neither is the other name such a runtime can have.
    const suffixed = suffixedRuntimeName('amber');
    await startByLabel(base, async () => [row('night', suffixed, 'birch')], logins).resolve(
      suffixed,
      undefined,
      undefined,
    );
    expect(seen.at(-1)).toBe(suffixed);
  });

  it('while the logins cannot be read, a name that could be a login’s stays as typed', async () => {
    const { base, seen } = source();
    const start = startByLabel(
      base,
      async () => rows,
      async () => {
        throw new Error('no logins');
      },
    );
    await start.resolve('other-name', undefined, undefined);
    await start.resolve('OTHER', undefined, undefined);
    await start.resolve('GLM work', undefined, undefined);
    expect(seen).toEqual(['other-name', 'OTHER', 'claude-you']);
  });
});
