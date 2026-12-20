import { FerretsPort, FerretConfigFile, FerretStateFile, PERSON_ORIGIN } from '../../../../../contract/index.ts';
import { FakeHarness, FakeRunner, ferretId } from '../../../../../contract/testing/index.ts';
import { host, portConsumer, record } from '../../ferrets/route-fixture.ts';
import { describe, expect, test } from 'bun:test';
import { sessionMoveModule } from '../../../../../daemon/modules/session-move.ts';
import { sessionMoveNeedsForTest } from './fixture.ts';
import { sessionView } from '../../../../support/daemon/session-view.ts';
import { SessionMoveError } from '../../../../../daemon/lib/runtime/mounts/session-move.ts';

describe('the validated source of a Warden move', () => {
  test('refuses under the move serial lock when a manual move already changed the source', async () => {
    const view = sessionView('wren');
    let source = 'claude-a';
    let readDone: () => void = () => {};
    const read = new Promise<void>(resolve => {
      readDone = resolve;
    });
    const needs = sessionMoveNeedsForTest({
      storage: {
        findSession: () => ({}),
        readConfig: async () => {
          await read;
          return view.config;
        },
        readState: async () => view.state,
      } as never,
      restart: { record: () => ({ runtime: source, handle: 'pane-1' }) } as never,
    });
    const move = sessionMoveModule.build(needs, undefined, undefined).provides;
    const result = move
      .move('wren', {
        agent: 'claude-b',
        expectedAgent: 'claude-a',
        allowContextDowngrade: false,
        forceInflight: false,
        origin: { kind: 'owner' } as never,
      })
      .catch(error => error);
    source = 'claude-c';
    readDone();
    const refused = await result;
    expect(refused).toBeInstanceOf(SessionMoveError);
    expect(refused.message).toMatch(/source|no longer on/);
  });
  for (const file of ['config', 'state'] as const)
    test(`a damaged ${file} file is a typed refusal that quotes none of it, on the real storage`, async () => {
      const first = await host([{ ...record('wren'), runtime: 'claude-a' }], {
        harness: new FakeHarness(),
        runner: new FakeRunner(),
        plugins: [portConsumer('warden')],
      });
      const view = sessionView('wren', { agent: 'claude-a' });
      const config = JSON.stringify({ format: 1, ...view.config });
      const state = JSON.stringify({ format: 1, ...view.state });
      first.state('ferrets').plant(FerretConfigFile, config, 'wren');
      first.state('ferrets').plant(FerretStateFile, state, 'wren');
      const kernel = await first.restart();
      try {
        await kernel.runJob('ferrets.index-rebuild');
        const broken = '{"private-words": ';
        if (file === 'config') kernel.state('ferrets').plant(FerretConfigFile, broken, 'wren');
        else kernel.state('ferrets').plant(FerretStateFile, broken, 'wren');
        const port = kernel.provided(FerretsPort, 'warden');
        const result = await port.move?.(ferretId('wren'), 'claude-b', {
          origin: PERSON_ORIGIN,
          movedBy: 'warden',
          expectedAgent: 'claude-a',
        });
        expect(result).toMatchObject({ ok: false, error: { code: 'unusable' } });
        expect(JSON.stringify(result)).not.toContain('private-words');
      } finally {
        await kernel.stop();
      }
    });
  test('the composed Ferrets API forwards the expected source into the serial move guard', async () => {
    const first = await host([{ ...record('wren'), runtime: 'claude-c' }], {
      harness: new FakeHarness(),
      runner: new FakeRunner(),
      plugins: [portConsumer('warden')],
    });
    const view = sessionView('wren', { agent: 'claude-c' });
    first.state('ferrets').plant(FerretConfigFile, JSON.stringify({ format: 1, ...view.config }), 'wren');
    first.state('ferrets').plant(FerretStateFile, JSON.stringify({ format: 1, ...view.state }), 'wren');
    const kernel = await first.restart();
    try {
      await kernel.runJob('ferrets.index-rebuild');
      const port = kernel.provided(FerretsPort, 'warden');
      const result = await port.move?.(ferretId('wren'), 'claude-b', {
        origin: PERSON_ORIGIN,
        movedBy: 'warden',
        expectedAgent: 'claude-a',
      });
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'refused', reason: 'it is no longer on the validated source login, so it was not moved' },
      });
      expect((await port.get(ferretId('wren')))?.runtime).toBe('claude-c');
    } finally {
      await kernel.stop();
    }
  });
});
