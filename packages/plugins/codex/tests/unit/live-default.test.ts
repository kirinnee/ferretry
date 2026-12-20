import { expect, test } from 'bun:test';
import { channelViewOf } from '@ferretry/plugin-runtimes/contract';
import { CODEX_FACTS } from '../../daemon/lib/facts.ts';
import { registeredCodex } from '../support/registered.ts';

test('Codex launches match the runtime view for every channel and Live replies setting, including relaunches', async () => {
  // Arrange: use the actual harness facts, never a duplicate protocol fixture.
  const subject = registeredCodex();
  const harness = subject.build();
  const spec = { ...subject.spec(), runtime: 'runtime' };
  const cases = [
    [undefined, true, 'protocol'],
    ['default', true, 'protocol'],
    [undefined, false, 'typed'],
    ['default', false, 'typed'],
    ['typed', true, 'typed'],
    ['typed', false, 'typed'],
    ['protocol', true, 'protocol'],
    ['protocol', false, 'protocol'],
  ] as const;
  try {
    for (const [asked, liveRepliesOn, expected] of cases) {
      const channel = channelViewOf({
        asked,
        liveRepliesOn,
        harnessKey: 'codex',
        displayName: 'Codex',
        protocol: CODEX_FACTS.protocol,
      });
      subject.channel(channel.resolved);
      subject.streaming(liveRepliesOn);

      // Act: the same harness follows fresh runtime choices at start and resume/revive.
      await harness.start(spec, subject.runner, {} as never);
      await harness.resume(spec, subject.runner, {} as never, 'native-thread');

      // Assert: the view shared by Replies/runtime show agrees with every launch.
      expect(channel.resolved).toBe(expected);
      expect(channel.replies).toMatchObject({ defaultsTo: liveRepliesOn ? 'protocol' : 'typed' });
      for (const launch of subject.commands.slice(-2)) {
        expect(launch.command.join(' ').includes('--remote')).toBe(expected === 'protocol');
        expect(launch.command.join(' ').includes('app-server --listen')).toBe(expected === 'protocol');
      }
      expect(subject.commands.at(-1)?.command.join(' ')).toContain('native-thread');
    }
  } finally {
    subject.cleanup();
  }
});
