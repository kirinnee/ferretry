import { describe, expect, test } from 'bun:test';
import { commandKindOf } from '../../../daemon/reader/lib/command-kind.ts';

/** What a ferret's shell command is for, read from invented command lines the way people and harnesses really write them. */
describe('the kind of a shell command', () => {
  test('is read from the real verb of each command, however it is split, wrapped or spelled', () => {
    const cases: readonly (readonly [string, string | undefined])[] = [
      // How a line is split into commands
      ['bun te\\st', 'test'],
      ['echo `date` && bun test', 'test'],
      ['echo `bun test`', undefined],
      ['# bun test\nls', undefined],
      ['ls # bun test', undefined],
      ['echo ${HOME} && bun test', 'test'],
      ['{ bun test; }', 'test'],
      // What wraps a command
      ['nix develop -c cargo test', 'test'],
      ['nix develop', undefined],
      ['nix-shell --run "pytest -q"', 'test'],
      ['bun x vitest run', 'test'],
      ['uv run pytest', 'test'],
      ['pnpm dlx tsc --noEmit', 'typecheck'],
      ['yarn dlx jest', 'test'],
      // What a package script or task is called
      ['npm run setup', 'install'],
      ['npm run deploy-everything', undefined],
      ['just lint', 'lint'],
      ['task build', 'build'],
      ['npm ls', undefined],
      ['yarn', 'install'],
      // Other toolchains
      ['cargo check', 'typecheck'],
      ['cargo clippy', 'lint'],
      ['cargo build --release', 'build'],
      ['cargo add serde', 'install'],
      ['cargo run', undefined],
      ['go vet ./...', 'typecheck'],
      ['go build ./...', 'build'],
      ['go mod download', 'install'],
      ['go run main.go', undefined],
      ['docker build .', 'build'],
      ['docker buildx bake', 'build'],
      ['podman build -t x .', 'build'],
      ['docker ps', undefined],
      ['playwright test', 'test'],
      ['playwright show-report', undefined],
      ['pip install requests', 'install'],
      ['apt-get install -y curl', 'install'],
      ['pip list', undefined],
    ];
    expect(cases.map(([command]) => [command, commandKindOf(command)])).toEqual(
      cases.map(([command, kind]) => [command, kind]),
    );
  });
});
