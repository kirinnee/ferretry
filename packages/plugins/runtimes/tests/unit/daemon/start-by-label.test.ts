import { describe, expect, it } from 'bun:test';
import type { RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { RuntimeIdSchema } from '../../../contract/index.ts';
import { startByLabel } from '../../../daemon/lib/service/start-by-label.ts';

const row = (id: string, label?: string) => ({
  id: RuntimeIdSchema.parse(id),
  ...(label === undefined ? {} : { label }),
});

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
    const start = startByLabel(base, async () => rows);
    // The answer names the stored one, so a start records what never changes.
    expect(await start.resolve('OTHER', undefined, 'auto')).toMatchObject({ ok: true, runtime: 'other' });
    // Everything after that asks by the stored name alone, so a record never follows somebody else's label.
    await start.catalog?.('OTHER');
    expect(seen).toEqual(['other', 'catalog:OTHER']);
  });

  it('a stored name always wins over a label, and an unknown name stays as typed', async () => {
    const { base, seen } = source();
    const start = startByLabel(base, async () => rows);
    expect(await start.resolve('work', undefined, undefined)).not.toHaveProperty('runtime');
    await start.resolve('nobody', undefined, undefined);
    expect(seen).toEqual(['work', 'nobody']);
  });

  it('a label two runtimes share, or a list that cannot be read, leaves the name as typed', async () => {
    const { base, seen } = source(false);
    const twice = startByLabel(base, async () => [row('a', 'Same'), row('b', 'same')]);
    await twice.resolve('SAME', undefined, undefined);
    const broken = startByLabel(base, async () => {
      throw new Error('no list');
    });
    await broken.resolve('x', undefined, undefined);
    expect(seen).toEqual(['SAME', 'x']);
    expect(twice.catalog).toBeUndefined();
    expect(await startByLabel(base, async () => rows).resolve('GLM WORK', undefined, undefined)).toMatchObject({
      runtime: 'claude-you',
    });
  });
});
