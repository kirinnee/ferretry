import { describe, expect, it } from 'bun:test';
import { render } from '../../../src/testing/react.ts';
import { noteClientDaemon } from '../../../src/connect/daemon-of.ts';
import { openHeldRequest } from '../../../src/shell/open-held-request.ts';
import { requestOpens } from '../../../src/shell/request-kinds.ts';
import { HeldDecideLine } from '../../../src/ui/held-decide-line.tsx';

describe('the line a page draws for a change that waits for the person’s OK', () => {
  it('has one button, Decide, that calls what the page gave it, and nothing like Confirm', () => {
    let pressed = 0;
    const view = render(<HeldDecideLine onDecide={() => (pressed += 1)} />);
    const buttons = view.root.findAllByType('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.children).toEqual(['Decide']);
    buttons[0]?.props.onClick();
    expect(pressed).toBe(1);
    expect(JSON.stringify(view.toJSON())).not.toContain('Confirm');
  });

  it('draws no button that does nothing when the machine gave no ask: it says it is not in Requests yet', () => {
    const view = render(<HeldDecideLine />);
    expect(view.root.findAllByType('button')).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).toContain('It is not in Requests yet.');
  });
});

describe('the press of Decide', () => {
  it('opens the window on the ask, on the machine the page’s client talks to', () => {
    const client = {};
    noteClientDaemon(client, 'daemon/a');
    const heard: string[] = [];
    const stop = requestOpens.subscribe(who => heard.push(who));
    openHeldRequest(client, 'A7');
    stop();
    expect(heard).toEqual(['daemon/a']);
    expect(requestOpens.take('daemon/a')).toBe('A7');
  });

  it('opens nothing for a change with no ask, or a client the shell did not make', () => {
    const known = {};
    noteClientDaemon(known, 'daemon/a');
    const heard: string[] = [];
    const stop = requestOpens.subscribe(who => heard.push(who));
    openHeldRequest(known, undefined);
    openHeldRequest({}, 'A7');
    stop();
    expect(heard).toEqual([]);
  });
});
