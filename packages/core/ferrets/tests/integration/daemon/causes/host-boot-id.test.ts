import { describe, it } from 'bun:test';
import should from 'should';
import { type BootHostFacts, type BootSpawn, hostBootId } from '../../../../daemon/adapters/causes/host-boot-id.ts';

const never: BootSpawn = {
  run: async () => {
    throw new Error('sysctl must not run here');
  },
};
const noProc: BootHostFacts['procSystemFile'] = async () => {
  throw new Error('no /proc here');
};

describe('hostBootId', () => {
  it('should read the Linux boot id from the kernel host facts, trimmed, and never run a program', async () => {
    // Arrange
    const asked: string[] = [];
    const host: BootHostFacts = {
      platform: 'linux',
      procSystemFile: async file => {
        asked.push(file);
        return 'f3c1-boot\n';
      },
    };

    // Act
    const id = await hostBootId(host, never).read();

    // Assert
    should(id).equal('f3c1-boot');
    should(asked).deepEqual(['sys/kernel/random/boot_id']);
  });

  it('should keep the boot id it read, because a boot id cannot change while the daemon runs', async () => {
    // Arrange
    let reads = 0;
    const source = hostBootId(
      {
        platform: 'linux',
        procSystemFile: async () => {
          reads += 1;
          return 'abc';
        },
      },
      never,
    );

    // Act
    await source.read();
    await source.read();

    // Assert
    should(reads).equal(1);
  });

  it('should read the macOS boot session through the kernel spawn', async () => {
    // Arrange
    const calls: { program: string; args: readonly string[] }[] = [];
    const spawn: BootSpawn = {
      run: async (program, args) => {
        calls.push({ program, args: args ?? [] });
        return { exitCode: 0, stdout: ' 7E1-uuid \n', stderr: '' } as never;
      },
    };

    // Act
    const id = await hostBootId({ platform: 'darwin', procSystemFile: noProc }, spawn).read();

    // Assert
    should(id).equal('7E1-uuid');
    should(calls).deepEqual([{ program: 'sysctl', args: ['-n', 'kern.bootsessionuuid'] }]);
  });

  it('should say nothing when sysctl fails, throws, or answers blank, and ask again next time', async () => {
    // Arrange
    const answers = [
      { exitCode: 1, stdout: 'x', stderr: '' },
      { exitCode: 0, stdout: '  \n', stderr: '' },
      'throw',
      { exitCode: 0, stdout: 'now-known', stderr: '' },
    ] as const;
    let at = 0;
    const source = hostBootId(
      { platform: 'darwin', procSystemFile: noProc },
      {
        run: async () => {
          const answer = answers[at++]!;
          if (answer === 'throw') throw new Error('no sysctl');
          return answer as never;
        },
      },
    );

    // Act
    const read = [await source.read(), await source.read(), await source.read(), await source.read()];

    // Assert
    should(read).deepEqual([undefined, undefined, undefined, 'now-known']);
  });

  it('should say nothing on Linux when /proc cannot be read, and on a host that is neither', async () => {
    // Arrange / Act / Assert
    should(await hostBootId({ platform: 'linux', procSystemFile: noProc }, never).read()).be.undefined();
    should(await hostBootId({ platform: 'win32', procSystemFile: noProc }, never).read()).be.undefined();
  });
});
