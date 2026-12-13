import { describe, expect, it } from 'bun:test';
import { ensureDom, mount, must } from '@ferretry/app/testing';
import { TerminalSnapshotView } from '../../../app/components/terminal-snapshot.tsx';
import { dimPieces, readInk, snapshotQuery } from '../../../app/components/terminal-snapshot-model.ts';
import { daemonConnection, daemonSessionScope } from '../../../app/shell.ts';

ensureDom();

const ESC = '\u001b';
const daemon = daemonConnection('dim-daemon');
const scope = daemonSessionScope(daemon, 'dim-session');

/** A Claude Code pane whose composer holds the DIM suggested prompt, ended by SGR 22 and by a reset. */
const suggested = `${ESC}[0m> ${ESC}[2m(voice mode on) Stop${ESC}[22m\n${ESC}[0m> ${ESC}[2mrun the tests${ESC}[0m\n> typed by the person${ESC}[0m`;

describe('dim text in a capture', () => {
  it('reads dim runs ended by SGR 22 and by a reset, and leaves typed text out', () => {
    const { text, dim } = readInk(suggested);
    expect(text).toBe('> (voice mode on) Stop\n> run the tests\n> typed by the person');
    expect(dim.map(([from, to]) => text.slice(from, to))).toEqual(['(voice mode on) Stop', 'run the tests']);
  });

  it('reads a capture without codes as itself, with nothing dim', () => {
    expect(readInk('$ bun test\nok')).toEqual({ text: '$ bun test\nok', dim: [] });
  });

  it('cuts a run at a dim boundary', () => {
    expect(dimPieces('abcdef', 10, [[12, 14]])).toEqual([
      { at: 10, text: 'ab', dim: false },
      { at: 12, text: 'cd', dim: true },
      { at: 14, text: 'ef', dim: false },
    ]);
  });

  it('asks for ink only when told to', () => {
    expect(snapshotQuery(true, 'history', true)).toEqual({ live: 'true', ink: 'true' });
    expect(snapshotQuery(true, 'screen')).toEqual({ live: 'true', scope: 'screen' });
  });

  it('draws the suggestion dim and the typed text not', async () => {
    const view = await mount(
      <TerminalSnapshotView daemon={daemon} scope={scope} readSnapshot={async () => suggested} />,
    );
    try {
      const pre = must(view.container.querySelector('pre'), 'the pane');
      const dimmed = [...pre.querySelectorAll('[data-terminal-dim]')].map(node => node.textContent);
      expect(dimmed).toEqual(['(voice mode on) Stop', 'run the tests']);
      expect(pre.textContent).toBe('> (voice mode on) Stop\n> run the tests\n> typed by the person');
      expect(pre.textContent).not.toContain(ESC);
    } finally {
      view.unmount();
    }
  });
});
