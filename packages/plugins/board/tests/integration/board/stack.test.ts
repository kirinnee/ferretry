/**
 * Work wiring E23, through the real service on real SQLite: a spec's `Repos` section writes the `stack-after` row, the merge
 * gate holds a stacked PR until the task below merged (bottom up), a dropped task below leaves the wait dangling, `undepend`
 * waives it for good, and the lead gets one retarget note per merge.
 */
import { afterEach, describe, it } from 'bun:test';
import should from 'should';
import {
  CardActionRequestSchema,
  linkedUnder,
  type PrLink,
  type Task,
  type TaskId,
  type TaskView,
  workSpecOf,
} from '../../../contract/index.ts';
import { BoardService } from '../../../daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../daemon/lib/lanes/index.ts';
import { StackKeeper } from '../../../daemon/lib/work/stack-keeper.ts';
import { INTEGRATION_BRANCH, STACK_ROW_NOTE } from '../../../daemon/lib/work/stack.ts';
import { FakeLanes, MACHINE, world } from '../../support/board.ts';
import { type BoardDbRig, boardDbRig } from '../../support/board-db-rig.ts';
import { workTask } from '../../support/work.ts';

const rigs: BoardDbRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const owner = { kind: 'owner' } as const;
const act = (request: object) => CardActionRequestSchema.parse(request);
const url = (number: number): string => `https://github.com/o/r/pull/${String(number)}`;
interface Refs {
  readonly head?: string;
  readonly base?: string;
}
const pr = (number: number, state: PrLink['state'] = 'open', refs: Refs = {}): PrLink => ({
  url: url(number),
  number,
  repo: 'o/r',
  state,
  draft: false,
  checks: 'passing',
  mergedAt: state === 'merged' ? '2026-12-01T00:00:00.000Z' : null,
  mergeSha: state === 'merged' ? String(number).repeat(40).slice(0, 40) : null,
  releasedIn: null,
  polledAt: '2026-12-01T00:00:00.000Z',
  ...(refs.head === undefined ? {} : { headRefName: refs.head }),
  ...(refs.base === undefined ? {} : { baseRefName: refs.base }),
});
const spec = (repos: string, version = 1) =>
  workSpecOf({ version, markdown: `# Make spec\n\n## Goal\n\nx\n\n## Repos\n\n${repos}\n` });
const made = (
  id: string,
  repos: string,
  branch: string | null,
  number: number,
  state: PrLink['state'] = 'open',
  refs: Refs = {},
) => workTask({ spec: spec(repos) }, { id, links: { prs: [pr(number, state, refs)], branch, commits: [], docs: [] } });

const open = async () => {
  const rig = await boardDbRig();
  rigs.push(rig);
  const warnings: string[] = [];
  // The service reaches the keeper late, as the wiring does: the keeper writes through the service.
  let keeper: StackKeeper | undefined;
  const service = new BoardService(
    world({
      store: rig.store as never,
      lanes: new FakeLanes(),
      serial: new KeyedSerial(),
      stack: { reconcile: async (id, board) => await keeper?.reconcile(id, board) },
    }),
  );
  const kept = new StackKeeper({
    store: rig.store,
    machineId: () => MACHINE,
    act: async (id, request, requestId) => await service.act(id, request, { kind: 'daemon' }, undefined, requestId),
    diagnostics: { warn: message => warnings.push(message) },
  });
  keeper = kept;
  const seed = async (task: Task) => await rig.store.write(task.id as TaskId, async () => ({ task, result: null }));
  /**
   * What a spec save does: stores the new spec text and brings the stack in line. The task's PRs stay the ones of the spec that
   * stands (these stories are about the stack, not about a superseded spec), so they are linked under the new version.
   */
  const saveSpec = async (id: string, repos: string, version: number) => {
    await rig.store.write(id as TaskId, async current => {
      const task = current as Task;
      const work = { ...(task.work as NonNullable<Task['work']>), spec: spec(repos, version) };
      return {
        task: {
          ...task,
          work,
          links: { ...task.links, prs: task.links.prs.map(link => ({ ...link, ...linkedUnder(work) })) },
        },
        result: null,
      };
    });
    return await kept.reconcile(id as TaskId);
  };
  /** What the watcher does when a PR merges: the link is made under the spec version that stands. */
  const merge = async (id: string, number: number, refs: Refs = {}) => {
    await rig.store.write(id as TaskId, async current => {
      const task = current as Task;
      return {
        task: {
          ...task,
          links: { ...task.links, prs: [{ ...pr(number, 'merged', refs), ...linkedUnder(task.work) }] },
        },
        result: null,
      };
    });
  };
  /** What the watcher does when a PR is retargeted or moved: the open PR now says these branches. */
  const repoint = async (id: string, number: number, refs: Refs) => {
    await rig.store.write(id as TaskId, async current => {
      const task = current as Task;
      return {
        task: { ...task, links: { ...task.links, prs: [{ ...pr(number, 'open', refs), ...linkedUnder(task.work) }] } },
        result: null,
      };
    });
  };
  /** What the lead does when the build passes: the `builtAt` milestone. */
  const built = async (id: string) => {
    await rig.store.write(id as TaskId, async current => {
      const task = current as Task;
      const work = task.work as NonNullable<Task['work']>;
      return {
        task: { ...task, work: { ...work, milestones: { ...work.milestones, builtAt: '2026-12-01T00:00:00.000Z' } } },
        result: null,
      };
    });
  };
  const notes = async (id: string) => (await view(id)).history.filter(event => event.type === 'note');
  const view = async (id: string) => (await service.card(id as TaskId)).card as TaskView;
  const gate = async (number: number) =>
    (await service.mergeGate(url(number))).waits.map(wait => [wait.card.id, wait.on.id, wait.until]);
  return { service, keeper: kept, seed, saveSpec, merge, repoint, built, notes, view, gate, warnings };
};

describe('a spec that names another task’s branch', () => {
  it('should write the stack-after wait on save, once, and show it in blockedBy', async () => {
    // Arrange
    const { seed, saveSpec, view } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));

    // Act
    const first = await saveSpec('F2', 'o/r into feature/a', 2);
    const events = (await view('F2')).history.length;
    const again = await saveSpec('F2', 'o/r into feature/a', 3);

    // Assert
    should(first).eql({ added: ['F1'], removed: [], problems: [] });
    should(again).eql({ added: [], removed: [], problems: [] });
    const stacked = await view('F2');
    should(stacked.blockedBy).eql([{ id: 'F1' }]);
    should(stacked.dependsOn).have.length(1);
    should(stacked.dependsOn[0]).containEql({ until: 'stack-after', freedBy: 'merged' });
    should(stacked.dependsOn[0]?.note).equal(STACK_ROW_NOTE);
    should(events).equal(stacked.history.length - 0);
  });

  it('should hold the stacked PR at the merge gate until the task below merged, and free it after', async () => {
    // Arrange
    const { seed, saveSpec, merge, gate } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act / Assert
    should(await gate(41)).eql([]);
    should(await gate(42)).eql([['F2', 'F1', 'stack-after']]);
    await merge('F1', 41);
    should(await gate(42)).eql([]);
  });

  it('should merge a three-task stack only bottom up', async () => {
    // Arrange
    const { seed, saveSpec, merge, gate } = await open();
    await seed(made('F1', 'o/r', 'b1', 41));
    await seed(made('F2', 'o/r', 'b2', 42));
    await seed(made('F3', 'o/r', 'b3', 43));
    await saveSpec('F2', 'o/r into b1', 2);
    await saveSpec('F3', 'o/r into b2', 2);

    // Act / Assert
    should(await gate(41)).eql([]);
    should(await gate(42)).eql([['F2', 'F1', 'stack-after']]);
    should(await gate(43)).eql([['F3', 'F2', 'stack-after']]);
    await merge('F1', 41);
    should(await gate(42)).eql([]);
    should(await gate(43)).eql([['F3', 'F2', 'stack-after']]);
    await merge('F2', 42);
    should(await gate(43)).eql([]);
  });

  it('should leave the wait dangling, never silently open, when the task below is dropped', async () => {
    // Arrange
    const { service, seed, saveSpec, view, gate } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act
    await service.act('F1', act({ action: 'drop', reason: 'not needed' }), owner);

    // Assert
    const stacked = await view('F2');
    should(stacked.blockedBy).eql([{ id: 'F1' }]);
    should(stacked.badges).containEql('dangling');
    should(await gate(42)).eql([['F2', 'F1', 'stack-after']]);
  });

  it('should be waived by undepend, and a later spec save never writes the waived wait back', async () => {
    // Arrange
    const { service, seed, saveSpec, view, gate } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act
    await service.act('F2', act({ action: 'undepend', task: { id: 'F1' }, reason: 'the base is stable' }), owner);
    const again = await saveSpec('F2', 'o/r into feature/a', 3);

    // Assert
    should(again).eql({ added: [], removed: [], problems: [] });
    should((await view('F2')).blockedBy).eql([]);
    should(await gate(42)).eql([]);
  });

  it('should drop the wait when the spec stops naming the branch', async () => {
    // Arrange
    const { seed, saveSpec, view } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act
    const report = await saveSpec('F2', 'o/r', 3);

    // Assert
    should(report).eql({ added: [], removed: ['F1'], problems: [] });
    should((await view('F2')).dependsOn).eql([]);
  });

  it('should refuse a stack that would close a loop, and say so', async () => {
    // Arrange: F2 is stacked on F1; now F1 names F2's branch
    const { seed, saveSpec } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act
    const report = await saveSpec('F1', 'o/r into feature/b', 2);

    // Assert
    should(report.added).eql([]);
    should(report.problems).have.length(1);
    should(report.problems[0]).containEql('&F1 could not wait on &F2');
    should(report.problems[0]).containEql('cycle');
  });

  it('should tell the lead once, in a card note, where to retarget the PR after the task below merged', async () => {
    // Arrange
    const { keeper, seed, saveSpec, merge, view } = await open();
    await seed(made('F1', 'o/r into main', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await saveSpec('F2', 'o/r into feature/a', 2);
    await keeper.tick();
    const quiet = (await view('F2')).history.filter(event => event.type === 'note');

    // Act
    await merge('F1', 41);
    await keeper.tick();
    await keeper.tick();

    // Assert
    const notes = (await view('F2')).history.filter(event => event.type === 'note');
    should(quiet).eql([]);
    should(notes).have.length(1);
    should(notes[0]).containEql({ text: `Retarget ${url(42)} onto main: &F1 merged.` });
    // The spent wait was freed with the note, so no later tick sees it again.
    should((await view('F2')).dependsOn).eql([]);
  });

  it('should write the row from the sweep tick alone, so a spec saved by any path is picked up', async () => {
    // Arrange
    const { keeper, seed, view } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r into feature/a', 'feature/b', 42));

    // Act
    await keeper.tick();

    // Assert
    should((await view('F2')).blockedBy).eql([{ id: 'F1' }]);
  });
});

describe('a stack whose tasks also clash on a file', () => {
  const clashing = async () => {
    const world = await open();
    await world.seed(made('F1', 'o/r', 'feature/a', 41));
    await world.seed(made('F2', 'o/r', 'feature/b', 42));
    // Both claim x.ts BEFORE the spec is saved: the daemon queues F2 behind F1 with its own claim-time wait.
    await world.service.act('F1', act({ action: 'file', path: 'x.ts' }), owner);
    await world.service.act('F2', act({ action: 'file', path: 'x.ts' }), owner);
    return world;
  };

  it('should replace the claim wait with the stack wait, so the PR is held until the task below MERGED, not merely built', async () => {
    // Arrange
    const { keeper, saveSpec, built, merge, view, gate, notes } = await clashing();
    should((await view('F2')).dependsOn.map(each => each.until)).eql(['shipped']);

    // Act
    const report = await saveSpec('F2', 'o/r into feature/a', 2);
    await built('F1');
    await keeper.tick();
    await keeper.tick();

    // Assert: built, not merged: the gate still holds on the stack row, and nothing else stands on the target
    should(report).eql({ added: ['F1'], removed: [], problems: [] });
    should((await view('F2')).dependsOn.map(each => each.until)).eql(['stack-after']);
    should((await view('F2')).blockedBy).eql([{ id: 'F1' }]);
    should(await gate(42)).eql([['F2', 'F1', 'stack-after']]);
    should(await notes('F2')).have.length(1);

    // Act: the task below merges
    await merge('F1', 41);
    await keeper.tick();
    await keeper.tick();

    // Assert: freed, and exactly one retarget note
    should(await gate(42)).eql([]);
    const told = (await notes('F2')).filter(event => 'text' in event && event.text.startsWith('Retarget'));
    should(told).have.length(1);
    should(told[0]).containEql({ text: `Retarget ${url(42)} onto ${INTEGRATION_BRANCH}: &F1 merged.` });
  });

  it('should keep a wait a person wrote on the target, say so once, and write the stack wait when that wait is freed', async () => {
    // Arrange
    const { service, keeper, saveSpec, view, gate, warnings } = await clashing();
    await service.act('F2', act({ action: 'block', kind: 'conflict', on: { id: 'F1' }, reason: 'by hand' }), owner);

    // Act
    const report = await saveSpec('F2', 'o/r into feature/a', 2);
    await keeper.tick();
    await keeper.tick();

    // Assert: the person's wait stands, untouched, and is said once
    should(report.added).eql([]);
    should(report.problems).have.length(1);
    should(report.problems[0]).containEql('already waits on it for conflict');
    should((await view('F2')).dependsOn.map(each => each.until)).eql(['conflict']);
    should(warnings.filter(warning => warning.includes('conflict'))).have.length(1);
    should((await gate(42)).map(wait => wait[2])).containEql('conflict');

    // Act: the person frees it
    await service.act('F2', act({ action: 'unblock', kind: 'conflict', on: { id: 'F1' } }), owner);
    await keeper.tick();

    // Assert: the stack wait takes its place
    should((await view('F2')).dependsOn.map(each => each.until)).eql(['stack-after']);
  });
});

describe('a stack found the way the normal flow records it', () => {
  it('should find the task below by the head of its open PR when no branch was ever linked', async () => {
    // Arrange: the watcher recorded the PR head; nobody ran "task link --branch"
    const { seed, saveSpec, view, gate } = await open();
    await seed(made('F1', 'o/r', null, 41, 'open', { head: 'feature/a', base: 'main' }));
    await seed(made('F2', 'o/r', null, 42, 'open', { head: 'feature/b', base: 'feature/a' }));

    // Act
    const report = await saveSpec('F2', 'o/r into feature/a', 2);

    // Assert
    should(report).eql({ added: ['F1'], removed: [], problems: [] });
    should((await view('F2')).blockedBy).eql([{ id: 'F1' }]);
    should(await gate(42)).eql([['F2', 'F1', 'stack-after']]);
  });

  it('should not stack on the head of a PR that already merged', async () => {
    // Arrange
    const { seed, saveSpec } = await open();
    await seed(made('F1', 'o/r', null, 41, 'merged', { head: 'feature/a' }));
    await seed(made('F2', 'o/r', null, 42));

    // Act / Assert
    should(await saveSpec('F2', 'o/r into feature/a', 2)).eql({ added: [], removed: [], problems: [] });
  });

  it('should not stack a child on its parent’s epic branch, nor on a shared branch', async () => {
    // Arrange: F2 is a child of F1, whose branch is the epic branch
    const { seed, saveSpec, view } = await open();
    await seed(made('F1', 'o/r', 'feature/epic', 41, 'open', { head: 'main' }));
    await seed({ ...made('F2', 'o/r', 'feature/b', 42), parent: { id: 'F1' } } as Task);

    // Act
    const epic = await saveSpec('F2', 'o/r into feature/epic', 2);
    const shared = await saveSpec('F2', 'o/r into main', 3);

    // Assert
    should(epic).eql({ added: [], removed: [], problems: [] });
    should(shared).eql({ added: [], removed: [], problems: [] });
    should((await view('F2')).dependsOn).eql([]);
  });
});

describe('where a stacked PR is retargeted', () => {
  it('should tell the top task of a three-task stack the base the middle one really merged into, in its note and its brief', async () => {
    // Arrange: F1 -> F2 -> F3, each PR into the branch of the one below
    const { keeper, seed, saveSpec, merge, repoint, notes, view } = await open();
    await seed(made('F1', 'o/r', 'b1', 41, 'open', { head: 'b1', base: 'integration' }));
    await seed(made('F2', 'o/r', 'b2', 42, 'open', { head: 'b2', base: 'b1' }));
    await seed(made('F3', 'o/r', 'b3', 43, 'open', { head: 'b3', base: 'b2' }));
    await saveSpec('F2', 'o/r into b1', 2);
    await saveSpec('F3', 'o/r into b2', 3);
    await keeper.tick();
    // The brief of each stacked task names where its PR goes after the one below: that task's real base now
    should((await keeper.mergeTarget('F2' as TaskId)).stacked).eql([{ task: { id: 'F1' }, retarget: 'integration' }]);
    should((await keeper.mergeTarget('F3' as TaskId)).stacked).eql([{ task: { id: 'F2' }, retarget: 'b1' }]);

    // Act: F1 merges; F2's lead retargets its PR onto the integration branch and saves its spec; then F2 merges
    await merge('F1', 41, { head: 'b1', base: 'integration' });
    await keeper.tick();
    await repoint('F2', 42, { head: 'b2', base: 'integration' });
    await saveSpec('F2', 'o/r', 4);
    await keeper.tick();
    const brief = (await keeper.mergeTarget('F3' as TaskId)).stacked;
    await merge('F2', 42, { head: 'b2', base: 'integration' });
    await keeper.tick();
    await keeper.tick();

    // Assert: F2 was told the integration branch, and so was F3 (never b1, which is merged and gone)
    const told = async (id: string) =>
      (await notes(id)).flatMap(event => ('text' in event && event.text.startsWith('Retarget') ? [event.text] : []));
    should(await told('F2')).eql([`Retarget ${url(42)} onto integration: &F1 merged.`]);
    should(await told('F3')).eql([`Retarget ${url(43)} onto integration: &F2 merged.`]);
    should(brief).eql([{ task: { id: 'F2' }, retarget: 'integration' }]);
    should((await view('F3')).dependsOn).eql([]);
  });
});

describe('the merge gate decides the stack live, whatever rows the sweep has written', () => {
  const held = [['F2', 'F1', 'stack-after']];

  it('should take the row out when the spec stops naming a base the task below holds only by its PR head', async () => {
    // Arrange
    const { service, seed, saveSpec, view, gate } = await open();
    await seed(made('F1', 'o/r', null, 41, 'open', { head: 'feature/a', base: 'main' }));
    await seed(made('F2', 'o/r', null, 42, 'open', { head: 'feature/b', base: 'feature/a' }));
    should(await saveSpec('F2', 'o/r into feature/a', 2)).containEql({ added: ['F1'] });
    should(await gate(42)).eql(held);

    // Act
    const report = await saveSpec('F2', 'o/r', 3);

    // Assert: no wait left on a stack the spec no longer names, and dropping F1 later strands nothing
    should(report).eql({ added: [], removed: ['F1'], problems: [] });
    should(await gate(42)).eql([]);
    await service.act('F1', act({ action: 'drop', reason: 'not needed' }), owner);
    const upper = await view('F2');
    should(upper.blockedBy).eql([]);
    should(upper.badges).not.containEql('dangling');
  });

  it('should not flap when the linked branch differs from the head of the open PR: the gate holds on every reconcile', async () => {
    // Arrange
    const { keeper, seed, saveSpec, view, gate } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41, 'open', { head: 'feature/a-2', base: 'main' }));
    await seed(made('F2', 'o/r', null, 42, 'open', { head: 'feature/b', base: 'feature/a-2' }));

    // Act
    const first = await saveSpec('F2', 'o/r into feature/a-2', 2);
    const heldFirst = await gate(42);
    const second = await keeper.reconcile('F2' as TaskId);
    const heldSecond = await gate(42);
    const third = await keeper.reconcile('F2' as TaskId);
    const heldThird = await gate(42);

    // Assert
    should(first.added).eql(['F1']);
    should(second).eql({ added: [], removed: [], problems: [] });
    should(third).eql({ added: [], removed: [], problems: [] });
    should([heldFirst, heldSecond, heldThird]).eql([held, held, held]);
    should((await view('F2')).history.filter(event => event.type === 'depended')).have.length(1);
  });

  it('should hold the PR until the task below MERGES when a hand-written build-after is freed by built', async () => {
    // Arrange
    const { service, keeper, seed, saveSpec, built, merge, view, gate } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await service.act('F2', act({ action: 'block', kind: 'build-after', on: { id: 'F1' }, reason: 'by hand' }), owner);
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act: the build passes, and the gate is read before the sweep ran, then after one tick, then after another
    await built('F1');
    const beforeTick = await gate(42);
    await keeper.tick();
    const afterTick = await gate(42);
    await keeper.tick();

    // Assert: the stack wait replaced the spent build-after (one wait per target) and holds, whatever the state of the rows
    should(beforeTick).eql(held);
    should(afterTick).eql(held);
    should((await view('F2')).dependsOn.map(each => [each.until, each.freedAt === undefined])).eql([
      ['stack-after', true],
    ]);
    should(await gate(42)).eql(held);

    // Act: the task below merges
    await merge('F1', 41);

    // Assert
    should(await gate(42)).eql([]);
  });

  it('should hold the PR in the very read after the owner unblocks a wait the stack wait was waiting behind', async () => {
    // Arrange
    const { service, keeper, seed, saveSpec, view, gate } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await service.act('F2', act({ action: 'block', kind: 'conflict', on: { id: 'F1' }, reason: 'by hand' }), owner);
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act: no sweep tick between the unblock and the read
    await service.act('F2', act({ action: 'unblock', kind: 'conflict', on: { id: 'F1' } }), owner);
    const immediately = await gate(42);
    await keeper.tick();

    // Assert
    should(immediately).eql(held);
    should(await gate(42)).eql(held);
    should((await view('F2')).dependsOn.map(each => [each.until, each.freedAt === undefined])).eql([
      ['stack-after', true],
    ]);
  });
});

describe('the merge gate holds only what the board stores: it reconciles the merge unit, then reads rows', () => {
  const held = [['F2', 'F1', 'stack-after']];

  it('should write the row before it answers, so undepend waives it and a dropped lower task leaves it dangling (P1)', async () => {
    // Arrange: the spec was never swept, so no row exists yet
    const first = await open();
    await first.seed(made('F1', 'o/r', 'feature/a', 41));
    await first.seed(made('F2', 'o/r into feature/a', 'feature/b', 42));
    should((await first.view('F2')).dependsOn).eql([]);

    // Act: the first read of the gate stores the row
    const answer = await first.gate(42);

    // Assert
    should(answer).eql(held);
    should((await first.view('F2')).blockedBy).eql([{ id: 'F1' }]);

    // Act: undepend opens it, in the very next read
    await first.service.act('F2', act({ action: 'undepend', task: { id: 'F1' }, reason: 'the base is stable' }), owner);

    // Assert
    should(await first.gate(42)).eql([]);

    // Arrange: a second world; the lower task is dropped after the row was written
    const second = await open();
    await second.seed(made('F1', 'o/r', 'feature/a', 41));
    await second.seed(made('F2', 'o/r into feature/a', 'feature/b', 42));
    should(await second.gate(42)).eql(held);

    // Act
    await second.service.act('F1', act({ action: 'drop', reason: 'not needed' }), owner);

    // Assert: dangling, never silently open
    should((await second.view('F2')).blockedBy).eql([{ id: 'F1' }]);
    should((await second.view('F2')).badges).containEql('dangling');
    should(await second.gate(42)).eql(held);
  });

  it('should let undepend waive a stack the spec save just wrote, before any sweep tick (P1)', async () => {
    // Arrange
    const { service, seed, saveSpec, gate } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act
    await service.act('F2', act({ action: 'undepend', task: { id: 'F1' }, reason: 'the base is stable' }), owner);

    // Assert
    should(await gate(42)).eql([]);
  });

  it('should hold neither PR for a loop of stacks: the refused stack stores nothing, so it holds nothing (P2)', async () => {
    // Arrange: F2 stacks on F1 first; F1 then names F2's branch, which would close a cycle
    const { keeper, seed, saveSpec, view, gate, warnings } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(made('F2', 'o/r', 'feature/b', 42));
    await saveSpec('F2', 'o/r into feature/a', 2);

    // Act
    const refused = await saveSpec('F1', 'o/r into feature/b', 2);
    await keeper.tick();

    // Assert: said once, stored nowhere; F1 can merge, so F2 follows it: no deadlock
    should(refused.added).eql([]);
    should(refused.problems).have.length(1);
    should(refused.problems[0]).containEql('would close a cycle');
    should((await view('F1')).dependsOn).eql([]);
    should(await gate(41)).eql([]);
    should(await gate(42)).eql(held);
    should(warnings.filter(warning => warning.includes('would close a cycle'))).have.length(1);
  });

  it('should store the loop on the side that is read first and hold nothing on the other, whichever PR asks first (P2)', async () => {
    // Arrange: both specs name each other's branch and nothing was swept
    const { seed, view, gate } = await open();
    await seed(made('F1', 'o/r into feature/b', 'feature/a', 41));
    await seed(made('F2', 'o/r into feature/a', 'feature/b', 42));

    // Act
    const first = await gate(41);
    const second = await gate(42);

    // Assert: one row, one holder; the other PR is free, so the pair can still merge
    should(first).eql([['F1', 'F2', 'stack-after']]);
    should(second).eql([]);
    should((await view('F1')).blockedBy).eql([{ id: 'F2' }]);
    should((await view('F2')).blockedBy).eql([]);
  });

  it('should hold nothing for a lower task that is not make work: the keeper stores no row for it (P3)', async () => {
    // Arrange: an act-kind task whose spec names the branch of the task below
    const { seed, view, gate } = await open();
    await seed(made('F1', 'o/r', 'feature/a', 41));
    await seed(
      workTask(
        { kind: 'act', spec: spec('o/r into feature/a') },
        { id: 'F2', links: { prs: [pr(42)], branch: 'feature/b', commits: [], docs: [] } },
      ),
    );

    // Act / Assert
    should(await gate(42)).eql([]);
    should((await view('F2')).dependsOn).eql([]);
    should((await view('F2')).blockedBy).eql([]);
  });
});
