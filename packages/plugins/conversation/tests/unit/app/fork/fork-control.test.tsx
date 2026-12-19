import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ensureDom, mount } from '@ferretry/app/testing';
import { prefetchForkDialog, useForkControl } from '../../../../app/fork/fork-control.ts';

ensureDom();

const app = resolve(import.meta.dir, '../../../../app');
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : /\.tsx?$/u.test(entry.name) ? [join(dir, entry.name)] : [],
  );

/** The files that name `module` in a STATIC import or export (a dynamic `import()` is how it stays out of the first screen). */
const staticImporters = (module: string): string[] =>
  sources(app).filter(file =>
    new RegExp(String.raw`^(?:import|export)\b[^;]*?from\s+['"][^'"]*${module}['"]`, 'mu').test(
      readFileSync(file, 'utf8'),
    ),
  );

describe('what the first screen does not carry', () => {
  test('the MCP App host is imported only by the mount that loads it on demand', () => {
    expect(staticImporters('mcp-app-host\\.tsx').map(file => file.replace(`${app}/`, ''))).toEqual([]);
  });

  test('the fork dialog is imported statically by nothing: the menus reach it through fork-control', () => {
    expect(staticImporters('fork-dialog\\.tsx').map(file => file.replace(`${app}/`, ''))).toEqual([]);
  });
});

describe('the fork control', () => {
  test('with no place (a suite) the fork is shown and enabled', async () => {
    let seen: ReturnType<typeof useForkControl> | undefined;
    const Probe = () => {
      seen = useForkControl();
      return null;
    };
    const view = await mount(<Probe />);
    expect(seen).toEqual({ shown: true, enabled: true });
    await view.unmount();
  });

  test('prefetching the dialog is safe to repeat', () => {
    expect(() => {
      prefetchForkDialog();
      prefetchForkDialog();
    }).not.toThrow();
  });
});
