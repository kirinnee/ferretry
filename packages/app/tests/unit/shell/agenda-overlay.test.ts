/** Opening the Agenda: one function, one overlay per machine, ids only, and a change is heard. */
import { afterEach, describe, expect, it } from 'bun:test';
import { agendaOverlay, closeAgenda, openAgenda, useAgendaOverlay } from '../../../src/shell/agenda-overlay.ts';

afterEach(() => {
  closeAgenda('m1');
  closeAgenda('m2');
});

describe('openAgenda', () => {
  it('opens the list, an item, or one ferret’s part of it, one overlay per machine, the last call winning', () => {
    openAgenda({ daemon: 'm1' });
    expect(agendaOverlay.current('m1')).toEqual({ daemon: 'm1' });
    openAgenda({ daemon: 'm1', ferret: 'f1' });
    expect(agendaOverlay.current('m1')).toEqual({ daemon: 'm1', ferret: 'f1' });
    openAgenda({ daemon: 'm1', ask: 'A3', ferret: 'f1' });
    expect(agendaOverlay.current('m1'), 'an item keeps its ferret for Back').toEqual({
      daemon: 'm1',
      ask: 'A3',
      ferret: 'f1',
    });
    expect(agendaOverlay.current('m2')).toBeUndefined();
  });

  it('is heard by the overlay, and closing leaves nothing open and says so once', () => {
    let heard = 0;
    const stop = agendaOverlay.subscribe(() => {
      heard += 1;
    });
    openAgenda({ daemon: 'm2' });
    closeAgenda('m2');
    closeAgenda('m2');
    stop();
    openAgenda({ daemon: 'm2' });
    expect(heard).toBe(2);
    expect(agendaOverlay.current('m2')).toEqual({ daemon: 'm2' });
  });
});

describe('the hook', () => {
  it('gives one open and one close that never change, and close with no machine closes every overlay', () => {
    const first = useAgendaOverlay();
    const second = useAgendaOverlay();
    expect(first).toBe(second);
    first.open({ daemon: 'm1', ferret: 'f1' });
    first.open({ daemon: 'm2' });
    first.close('m1');
    expect(agendaOverlay.current('m1')).toBeUndefined();
    expect(agendaOverlay.current('m2')).toEqual({ daemon: 'm2' });
    first.close();
    expect(agendaOverlay.current('m2')).toBeUndefined();
  });
});
