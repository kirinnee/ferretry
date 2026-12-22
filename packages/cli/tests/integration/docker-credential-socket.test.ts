import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askHelper } from '../../src/adapters/docker-credential/socket.ts';

const folders: string[] = [];
const servers: { stop(): void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function listen(answer: (line: string) => string | undefined): string {
  const folder = mkdtempSync(join(tmpdir(), 'fy-dc-'));
  folders.push(folder);
  const path = join(folder, 'h.sock');
  servers.push(
    Bun.listen({
      unix: path,
      socket: {
        data(socket, data) {
          const reply = answer(Buffer.from(data).toString('utf8'));
          if (reply !== undefined) socket.write(reply);
          socket.end();
        },
        open() {},
        close() {},
        error() {},
      },
    }),
  );
  return path;
}

describe('asking the helper socket', () => {
  test('sends one line and returns everything written until the socket closes', async () => {
    const path = listen(line => `{"got":"${line.trim()}"}`);
    expect(await askHelper(path, 'get https://index.docker.io/v1/')).toBe('{"got":"get https://index.docker.io/v1/"}');
  });
  test('a socket that answers nothing is an empty answer, and one that is not there is undefined', async () => {
    expect(
      await askHelper(
        listen(() => undefined),
        'get x',
      ),
    ).toBe('');
    expect(await askHelper(join(tmpdir(), 'fy-dc-absent', 'h.sock'), 'get x')).toBeUndefined();
  });
});
