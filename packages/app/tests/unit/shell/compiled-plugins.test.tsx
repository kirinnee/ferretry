import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { useCompiledPlugins } from '../../../src/shell/app-hooks.ts';
import { ShellContext, type ShellModel } from '../../../src/shell/context.tsx';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';

/** Settings › Plugins reads the plugins this app was built with from the shell; with no shell there are none. */
function Ids() {
  return (
    <p>
      {useCompiledPlugins()
        .map(entry => entry.id)
        .join(',')}
    </p>
  );
}

describe('useCompiledPlugins', () => {
  test('is empty outside a shell', () => {
    expect(renderToStaticMarkup(<Ids />)).toBe('<p></p>');
  });

  test('lists every compiled plugin inside one', () => {
    const surfaces = [{ id: 'a' }, { id: 'b' }] as unknown as readonly SurfaceEntry[];
    const shell = { runtime: { surfaces } } as unknown as ShellModel;
    expect(
      renderToStaticMarkup(
        <ShellContext.Provider value={shell}>
          <Ids />
        </ShellContext.Provider>,
      ),
    ).toBe('<p>a,b</p>');
  });
});
