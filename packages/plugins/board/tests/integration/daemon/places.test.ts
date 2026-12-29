import { expect, test } from 'bun:test';
import type { PlacesApi, PlaceSaid } from '@ferretry/core-asks/contract';
import { withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { ADDED_SECTION, requiredSections, triageDepth } from '../../../contract/index.ts';
import { BORDER_PART } from '../../../daemon/lib/work/borders.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** What other plugins add to a task, over the Board's real routes and store; the plugin is made up and the Board is told nothing about it. */
const world = async (places?: PlacesApi) => {
  /** The items the Board raised, in the words it gave them. */
  const items: string[] = [];
  const base = await boot({
    through: view => {
      const agendas = withAgendas(view);
      return new Proxy(agendas, {
        get: (target, name) =>
          name === 'raiseAgenda'
            ? async (...args: Parameters<NonNullable<typeof agendas.raiseAgenda>>) => {
                items.push(JSON.stringify(args[0]));
                return await target.raiseAgenda?.(...args);
              }
            : Reflect.get(target, name),
      });
    },
    ...(places === undefined ? {} : { uses: { places } }),
  });
  await base.host.request('PUT', '/v1/board/projects/unfiled/switch', { body: { on: true }, headers: as('owner') });
  const made = await makeTask(base.host);
  const record = triage();
  await base.store.write(made.id as never, async current => ({
    task: {
      ...(current as object),
      work: { kind: 'make', stage: 'spec', triage: record, topic: { ferret: 'f1', id: 'A7' } },
    } as never,
    result: undefined,
  }));
  const text = requiredSections(record.kind, triageDepth(record))
    .map(name => `## ${name}\n\n${name === 'Decisions' ? '- as it was [rule]' : 'said'}\n`)
    .join('\n');
  const written = await base.host.request('PUT', `/v1/board/tasks/${made.id}/spec`, {
    body: { markdown: `# Spec\n\n${text}` },
    headers: as('ferret:f1'),
  });
  const stored = (await base.store.get(made.id as never))?.work?.spec?.markdown ?? '';
  const sources = base.contribution('launch.parts') as readonly {
    readonly id: string;
    readonly item: { parts(spec: unknown): Promise<readonly { readonly id?: string; readonly text?: string }[]> };
  }[];
  const parts = await sources.find(each => each.id === 'board-borders')?.item.parts({ ferret: 'f1', harness: 'codex' });
  return { ...base, id: made.id, written, stored, parts, items };
};

test('a plan, the answer of its verb and the start of its ferret carry what a plugin adds', async () => {
  const said: PlaceSaid[] = [];
  const w = await world({
    tags: async () => new Map(),
    segments: async () => [],
    planLines: async () => [{ text: 'Reaches into Coffee', decision: true, by: 'shelves' }],
    border: async (thing, reader) => `${reader} on ${thing.id}: stay on Tea.`,
    says: async one => (said.push(one), ['Stay on the shelf Tea.']),
  });
  expect(w.written.status).toBe(200);
  expect(w.written.json<{ says?: readonly string[] }>().says).toEqual(['Stay on the shelf Tea.']);
  expect(w.stored).toEndWith(`## ${ADDED_SECTION}\n\n- Reaches into Coffee (new)\n`);
  expect(said).toMatchObject([{ verb: 'spec', stage: 'spec', task: { kind: 'task', id: w.id }, ferret: 'f1' }]);
  expect(w.parts).toEqual([{ kind: 'instruction', id: BORDER_PART, text: `work on ${w.id}: stay on Tea.` } as never]);
  // The owner is asked, and reads the decision before the yes.
  expect(w.items).toHaveLength(1);
  expect(w.items[0]).toContain('Reaches into Coffee');
});

test('with no plugin the plan is stored as it was written, the answer has no such field and the start no such part', async () => {
  const w = await world();
  expect(w.written.status).toBe(200);
  expect(w.written.json<object>()).not.toHaveProperty('says');
  expect(w.stored).not.toContain(ADDED_SECTION);
  expect(w.parts).toEqual([]);
});
