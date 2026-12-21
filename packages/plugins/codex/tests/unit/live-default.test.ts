import { expect, test } from 'bun:test';
import { channelViewOf } from '@ferretry/plugin-runtimes/contract';
import { CODEX_FACTS } from '../../daemon/lib/facts.ts';
import { registeredCodex } from '../support/registered.ts';

test('Codex starts match the runtime view; resumes use Normal until current permissions can be enforced over remote', async () => {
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
      expect(channel.why).toBe(
        expected === 'protocol' ? 'Live for new conversations; a resumed conversation runs Normal.' : undefined,
      );
      expect(channel.replies).toMatchObject({ defaultsTo: liveRepliesOn ? 'protocol' : 'typed' });
      expect(subject.commands.at(-2)?.command.join(' ').includes('--remote')).toBe(expected === 'protocol');
      expect(subject.commands.at(-1)?.command.join(' ').includes('--remote')).toBe(false);
      expect(subject.commands.at(-1)?.command).toContain('--ask-for-approval=on-request');
      expect(subject.commands.at(-1)?.command).toContain('--sandbox=workspace-write');
      expect(subject.commands.at(-1)?.command.join(' ')).toContain('native-thread');
    }
  } finally {
    subject.cleanup();
  }
});

test('a Live thread saved under skip resumes with the current auto policy on the Normal route', async () => {
  const subject = registeredCodex();
  subject.channel('protocol');
  subject.mode('skip');
  const harness = subject.build();
  const spec = { ...subject.spec(), runtime: 'runtime' };
  try {
    await harness.start(spec, subject.runner, {} as never);
    expect(subject.commands.at(-1)?.command.join(' ')).toContain('--remote');
    expect(subject.commands.at(-1)?.command.join(' ')).toContain('approval_policy="never"');
    subject.mode('auto');
    await harness.resume(spec, subject.runner, {} as never, 'saved-skip-thread');
    const command = subject.commands.at(-1)?.command ?? [];
    expect(command).toContain('saved-skip-thread');
    expect(command).toContain('--ask-for-approval=on-request');
    expect(command).toContain('--sandbox=workspace-write');
    expect(command).not.toContain('--remote');
    expect(command).not.toContain('--ask-for-approval=never');
    expect(command).not.toContain('--sandbox=danger-full-access');
  } finally {
    await subject.stopDaemon();
    subject.cleanup();
  }
});
