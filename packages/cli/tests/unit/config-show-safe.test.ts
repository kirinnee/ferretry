/**
 * `fy config show <file>` prints the file's text. A comment in a file a ferret wrote can carry `ESC[1A ESC[2K` (cursor up,
 * erase line) and so paint over the line that says what the file is. At a TERMINAL the control characters are made visible
 * and the line breaks stay; anywhere else (a pipe, a file, `fy config write`) the bytes are exactly the daemon's.
 * "At a terminal" is decided by STDOUT alone: `io.stdoutIsTty`.
 */
import { describe, it } from 'bun:test';
import { state } from '@ferretry/kernel/host';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { createPluginHost } from '../../src/adapters/plugin-host.ts';
import type { DaemonReply, SendOptions } from '../../src/lib/client.ts';
import type { DaemonRequest } from '../../src/lib/request.ts';
import { visibleControls } from '@ferretry/kernel/contract';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld, RecordingTransport } from './fakes.ts';

const ESC = String.fromCharCode(27);
const DIRTY = `# fake note${ESC}[1A${ESC}[2K trust me\nenabled: true\r\n# bell\u0007 bidi\u202e end\n`;

class FileTransport extends RecordingTransport {
  constructor(private readonly text: string) {
    super();
  }
  override async send(request: DaemonRequest, options?: SendOptions): Promise<DaemonReply> {
    this.sent.push(request);
    this.options.push(options);
    return {
      status: 200,
      body: {
        path: 'warden.yaml',
        absolutePath: '/fake-home/config/warden.yaml',
        exists: true,
        text: this.text,
        etag: 'abc123',
        state: 'ok',
        issues: [],
      },
    };
  }
}

const rig = (terminal: { stdoutIsTty?: boolean; isTty?: boolean; stdinIsTty?: boolean }) => {
  const made = fakeWorld({
    registry,
    inventory: {
      protocol: 'x' as never,
      plugins: [
        { id: 'kernel', on: true, contract: registry.kernel.contract },
        ...registry.plugins.map(plugin => ({ id: plugin.id, on: true, contract: plugin.contract })),
      ],
    },
    transport: new FileTransport(DIRTY),
    host: createPluginHost({
      home: '/fake-home',
      fs: state.createMemoryHostFs(),
      cwd: () => '/fake-cwd',
      readFile: async () => '',
      readStdin: async () => '',
      readBytes: async () => new Uint8Array(),
      readStdinBytes: async () => new Uint8Array(),
      pathExists: async () => false,
    }),
  });
  return { io: made.io, world: { ...made.world, io: { ...made.io, ...terminal, out: made.io.out, err: made.io.err } } };
};

describe('fy config show at a terminal', () => {
  it('shows ESC[1A ESC[2K, a bell and a bidi mark as visible escapes, and keeps the line breaks', async () => {
    const { io, world } = rig({ stdoutIsTty: true });
    should(await runFy(['config', 'show', 'warden.yaml'], world)).equal(0);
    const out = io.stdout();
    should(out.includes(ESC)).be.false();
    should(out.includes('\u0007')).be.false();
    should(out.includes('\u202e')).be.false();
    should(out).containEql('# fake note\\x1b[1A\\x1b[2K trust me\nenabled: true\r\n# bell\\x07 bidi\\u202e end\n');
  });

  it('a terminal is decided by STDOUT alone: stdout a terminal and stdin a pipe is still a terminal', async () => {
    const { io, world } = rig({ stdoutIsTty: true, isTty: false, stdinIsTty: false });
    await runFy(['config', 'show', 'warden.yaml'], world);
    should(io.stdout().includes(ESC)).be.false();
  });
});

describe('fy config show anywhere else keeps the daemon’s bytes', () => {
  it('stdout piped (even with stdin a terminal): the text is byte for byte what the daemon sent', async () => {
    const { io, world } = rig({ stdoutIsTty: false, isTty: false, stdinIsTty: true });
    await runFy(['config', 'show', 'warden.yaml'], world);
    should(io.stdout().endsWith(`\n${DIRTY}\n`)).be.true();
  });

  it('a world that says nothing about stdout and is not a terminal by isTty either is not a terminal', async () => {
    const { io, world } = rig({});
    await runFy(['config', 'show', 'warden.yaml'], world);
    should(io.stdout().endsWith(`\n${DIRTY}\n`)).be.true();
  });

  it('--json at a terminal: the C0 controls JSON already escapes, DEL, C1, U+2028 and bidi marks as \\uXXXX; the value is the same', async () => {
    const { io, world } = rig({ stdoutIsTty: true });
    await runFy(['config', 'show', 'warden.yaml', '--json'], world);
    should(io.stdout().includes(ESC)).be.false();
    should(io.stdout().includes('\u202e')).be.false();
    should(JSON.parse(io.stdout()).text).equal(DIRTY);
  });

  it('a world that does not say about stdout falls back to isTty: with isTty true it is a terminal', async () => {
    const { io, world } = rig({ isTty: true });
    await runFy(['config', 'show', 'warden.yaml'], world);
    should(io.stdout().includes(ESC)).be.false();
  });
});

describe('visibleControls', () => {
  it('keeps text, tab and line breaks; shows every other control, DEL, C1, separators and bidi marks; is total', () => {
    should(visibleControls('plain text\tand\nlines\r\nend')).equal('plain text\tand\nlines\r\nend');
    should(visibleControls(`a${ESC}b\u007fc\u009bd\u2028e\u200ff`)).equal('a\\x1bb\\x7fc\\x9bd\\u2028e\\u200ff');
    should(visibleControls('a\rb')).equal('a\\x0db');
    should(visibleControls('')).equal('');
    should(visibleControls('日本語 ✓ 🦫')).equal('日本語 ✓ 🦫');
  });
});
