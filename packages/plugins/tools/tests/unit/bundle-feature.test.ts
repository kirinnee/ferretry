import { describe, expect, test } from 'bun:test';
import { toolAuthoringSource } from '../../daemon/features/bundle/authoring.ts';
import { createToolBundleProvider } from '../../daemon/features/bundle/index.ts';
import { ToolsRefused } from '../../daemon/lib/ports.ts';
import { ToolBundleSchema } from '../../daemon/lib/bundle/package.ts';
import { RegistryItemRefusal } from '@ferretry/plugin-registry/contract';
import { approval, part, target } from './bundle-support.ts';
import { PROJECTS, world } from './support.ts';

describe('tool bundle wiring', () => {
  test('the common installer’s business refusals reach the registry as their sentence; unexpected faults stay faults', async () => {
    // Arrange
    const base = world();
    let failure: Error = new ToolsRefused(409, 'a different package already owns this tool name');
    const subject = createToolBundleProvider({
      packages: base.packages,
      installs: base.installs,
      projects: async () => PROJECTS,
      change: async () => {
        throw failure;
      },
      programs: {
        prepare: () => {},
        locate: () => ({ ok: true, path: '/a/program' }),
        forget: () => {},
        state: () => ({ state: 'ready' }),
      },
    });
    const prepared = await subject.prepare({ part: part(), target, previous: undefined });
    // Act / Assert
    await expect(prepared.apply(approval)).rejects.toBeInstanceOf(RegistryItemRefusal);
    await expect(prepared.apply(approval)).rejects.toThrow('different package already owns');
    failure = new Error('unexpected write fault');
    await expect(prepared.apply(approval)).rejects.toBe(failure);
  });

  test('starts all builds first and refuses the entire install until all pins are ready', async () => {
    // Arrange
    const base = world();
    const preparedNames: string[] = [];
    const locatedNames: string[] = [];
    let status: 'building' | 'failed' | 'ready' = 'building';
    const subject = createToolBundleProvider({
      packages: base.packages,
      installs: base.installs,
      projects: async () => PROJECTS,
      change: async (project, work) => await base.service.change(project, work),
      programs: {
        prepare: (_flake, name) => {
          preparedNames.push(name);
        },
        locate: (_flake, name) => {
          if (name !== undefined) locatedNames.push(name);
          return status === 'ready'
            ? { ok: true, path: '/a/program' }
            : status === 'building'
              ? { ok: false, state: 'building' }
              : { ok: false, state: 'failed', sentence: 'failed' };
        },
        forget: () => {},
        state: () => ({ state: 'ready' }),
      },
    });
    const prepared = await subject.prepare({ part: part(), target, previous: undefined });
    // Act / Assert
    await expect(prepared.apply(approval)).rejects.toThrow('building');
    // The build keeps the output that holds THIS command, so it is asked for by the same name it is looked up by.
    expect(preparedNames).toHaveLength(2);
    expect(preparedNames).toContain(locatedNames[0] as string);
    expect(base.installs.writes).toBe(0);
    status = 'failed';
    await expect(prepared.apply(approval)).rejects.toThrow('failed to build');
    status = 'ready';
    await prepared.apply(approval);
    expect(base.installs.writes).toBe(1);
  });

  test('the two portable plain skills use the regular skill launch seam, once per source', async () => {
    // Arrange
    const written: { name: string; text: string }[] = [];
    const subject = toolAuthoringSource({
      state: {
        write: async (_def: unknown, text: unknown, name?: string) => {
          written.push({ name: name!, text: String(text) });
        },
      } as never,
      roots: { share: async ({ name }: { name: string }) => ({ shared: name }) } as never,
    });
    const spec = { harness: 'codex', folder: '/work', ferret: 'f1' } as never;
    // Act
    expect(await subject.parts({ harness: 'not-a-recorded-harness' } as never)).toEqual([]);
    const actual = await subject.parts(spec);
    await subject.parts(spec);
    // Assert
    expect(written).toHaveLength(2);
    expect(written.map(file => file.name)).toEqual(['make-a-tool/SKILL.md', 'pack-my-tools/SKILL.md']);
    expect(written.every(file => file.text.startsWith('---\nname:'))).toBe(true);
    const bundle = ToolBundleSchema.parse(part().payload);
    for (const file of written) {
      expect(
        ToolBundleSchema.safeParse({
          tools: [{ ...bundle.tools[0]!, skill: [{ path: 'SKILL.md', content: file.text }] }],
        }).success,
        file.name,
      ).toBe(true);
    }
    expect(actual).toMatchObject([
      { kind: 'skill', name: 'make-a-tool' },
      { kind: 'skill', name: 'pack-my-tools' },
    ]);
  });

  test('a failed authoring-skill publication can be retried on the next launch', async () => {
    // Arrange
    let fail = true;
    const subject = toolAuthoringSource({
      state: {
        write: async () => {
          if (fail) throw new Error('write failed');
        },
      } as never,
      roots: { share: async () => ({ shared: true }) } as never,
    });
    const spec = { harness: 'codex' } as never;
    // Act / Assert
    await expect(subject.parts(spec)).rejects.toThrow('write failed');
    fail = false;
    expect(await subject.parts(spec)).toHaveLength(2);
  });
});
