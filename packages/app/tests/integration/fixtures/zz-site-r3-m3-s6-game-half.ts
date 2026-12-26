/** THROWAWAY (website pictures): a tiny plugin client half the way a ferret would write one (same shape as examples/plugins/hello-panel). A tic-tac-toe panel.
 * Round 3: the board takes the width it has (square cells) and the status and the New game button sit beside it, so the panel fills a narrow window. */
type Element = unknown;
interface FrameReact {
  readonly createElement: (type: string, props?: Record<string, unknown> | null, ...children: unknown[]) => Element;
  readonly useState: <T>(initial: T | (() => T)) => [T, (next: T | ((previous: T) => T)) => void];
}
const frame = (globalThis as unknown as { readonly fyFrame: { readonly react: FrameReact } }).fyFrame;
const { createElement: h, useState } = frame.react;

const manifest = {
  id: 'tic-tac-toe',
  title: 'Tic-tac-toe',
  ui: { panels: [{ slot: 'ferret.side', id: 'game', order: 90 }] },
};
const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const winnerOf = (cells: readonly string[]): string => {
  for (const [a, b, c] of LINES) if (cells[a as number] !== '' && cells[a as number] === cells[b as number] && cells[a as number] === cells[c as number]) return cells[a as number] as string;
  return '';
};

export default {
  half: 'app',
  manifest,
  build: () => {
    const Game = (): Element => {
      const [cells, setCells] = useState<string[]>(Array(9).fill(''));
      const [turn, setTurn] = useState('X');
      const won = winnerOf(cells);
      const play = (at: number): void => {
        if (cells[at] !== '' || won !== '') return;
        const next = cells.slice();
        next[at] = turn;
        setCells(next);
        setTurn(turn === 'X' ? 'O' : 'X');
      };
      const status = won !== '' ? `${won} wins!` : `${turn} to move`;
      return h(
        'div',
        { className: 'fy-stack' },
        h(
          'div',
          { className: 'fy-row', style: { flexWrap: 'nowrap', alignItems: 'center', gap: '16px' } },
          h(
            'div',
            { style: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', containerType: 'inline-size', flex: '1 1 0px', minWidth: '0px', maxWidth: '320px' } },
            // the mark grows with its square: 15 hundredths of the board's width
            h('style', null, '[data-cell]{font-size:36px}@container (min-width:0px){[data-cell]{font-size:15cqw}}'),
            cells.map((cell, at) =>
              h('button', { key: at, type: 'button', className: 'fy-btn', 'data-cell': String(at), 'aria-label': `Square ${at + 1}${cell === '' ? '' : `: ${cell}`}`, style: { aspectRatio: '1' }, onClick: () => play(at) }, cell),
            ),
          ),
          h(
            'div',
            { className: 'fy-stack', style: { flex: '0 0 104px', gap: '12px' } },
            h('p', { className: 'fy-muted', role: 'status', 'data-status': '', style: { margin: '0', fontSize: '18px', lineHeight: '1.3', fontWeight: '600', color: 'var(--fg, inherit)' } }, status),
            h('button', { className: 'fy-btn', type: 'button', onClick: () => { setCells(Array(9).fill('')); setTurn('X'); } }, 'New game'),
          ),
        ),
      );
    };
    return { panels: { game: Game } };
  },
};
