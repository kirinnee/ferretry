import { describe, expect, test } from 'bun:test';
import { ferretLabel, ferretTask, ferretTitles } from '../../../../app/lib/ferret-title.ts';
import { ferretSummary } from './support.ts';

const named = (over: Parameters<typeof ferretSummary>[1]) => ferretSummary('abc123', over);

describe('what a ferret row is titled', () => {
  test('a titled ferret is titled by its task, the ferret second', () => {
    expect(ferretTitles(named({ title: 'Meadow Work' }))).toEqual({ title: 'Meadow Work', ferret: 'Hadi' });
  });

  test('a ferret with no task is titled by its folder, the ferret second', () => {
    expect(ferretTitles(named({}))).toEqual({ title: 'home-manager', ferret: 'Hadi' });
    expect(ferretTask(named({ title: undefined }))).toBe('');
  });

  test('a title that only repeats the callsign is no task', () => {
    expect(ferretTitles(named({ title: 'Hadi' })).title).toBe('home-manager');
  });

  test('with no folder segment either the callsign titles it, then the id', () => {
    expect(ferretTitles(named({ folder: '/' }))).toEqual({ title: 'Hadi', ferret: null });
  });

  test('on a linked machine, the folder name there titles it, and with none the callsign', () => {
    const linked = { folder: undefined, machine: 'h1', machineFolder: 'api' };
    expect(ferretTitles(named(linked))).toEqual({ title: 'api', ferret: 'Hadi' });
    expect(ferretTitles(named({ ...linked, machineFolder: undefined }))).toEqual({ title: 'Hadi', ferret: null });
  });

  test('a windows folder titles it by its last segment', () => {
    expect(ferretTitles(named({ folder: 'C:\\work\\home-manager\\' })).title).toBe('home-manager');
  });

  test('the start placeholder is never a title', () => {
    expect(ferretTask(named({ title: 'interactive' }))).toBe('');
    expect(ferretTitles(named({ title: 'Interactive' })).title).toBe('home-manager');
    expect(ferretTitles(named({ title: 'Interactive', titleSource: 'auto' })).title).toBe('home-manager');
  });

  test('an owner who chose Interactive as the title keeps it', () => {
    expect(ferretTask(named({ title: 'Interactive', titleSource: 'owner' }))).toBe('Interactive');
    expect(ferretTitles(named({ title: 'Interactive', titleSource: 'owner' })).title).toBe('Interactive');
  });

  test('the one-line label is the title alone', () => {
    expect(ferretLabel(named({}))).toBe('home-manager');
    expect(ferretLabel(named({ title: 'Meadow Work' }))).toBe('Meadow Work');
  });
});
