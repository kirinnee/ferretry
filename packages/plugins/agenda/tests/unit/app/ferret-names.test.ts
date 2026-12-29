import { describe, expect, it } from 'bun:test';
import { FerretNames, calledBy, ferretLabel, parseNames } from '../../../app/lib/ferret-names.ts';
import { askWorld } from '../../support/app/ask-world.ts';

const listed = [
  { id: 'f1', name: 'ms-98', title: 'Fix the build', state: 'working', folder: '/work/f1' },
  { id: 'f2' },
  { name: 'no-id' },
  'junk',
];

describe('what the list says of a ferret', () => {
  it('reads a bare list or one under `ferrets`, dropping rows with no id', () => {
    const names = parseNames(listed);
    expect([...names.keys()]).toEqual(['f1', 'f2']);
    expect(names.get('f1')).toEqual({
      callsign: 'Ms-98',
      handle: 'ms-98',
      task: 'Fix the build',
      status: 'working',
      cwd: '/work/f1',
    });
    expect(names.get('f2')?.callsign).toBe('F2');
    expect(parseNames({ ferrets: listed }).size).toBe(2);
    expect(parseNames(null).size).toBe(0);
    expect(parseNames({}).size).toBe(0);
  });

  it('names a ferret by its callsign in a Request title, never by its task, and by nothing while the list has not named it', () => {
    const names = parseNames(listed);
    expect(names.get('f1')?.task).toBe('Fix the build');
    expect(calledBy(names, 'f1')).toBe('Ms-98');
    expect(calledBy(names, 'nobody')).toBeUndefined();
    expect(calledBy(new Map(), 'f1')).toBeUndefined();
    // Learned of by a title only, or listed with no name: the id spelled as a callsign is not a name.
    expect(calledBy(names, 'f2')).toBeUndefined();
    const learned = new FerretNames();
    learned.learn(new Map([['f1', 'Fix the build']]));
    expect(calledBy(learned.getSnapshot(), 'f1')).toBeUndefined();
  });

  it('names an unlisted ferret by the callsign its id spells, and none by nothing', () => {
    const names = parseNames(listed);
    expect(ferretLabel(names, 'f1')).toBe('Ms-98');
    expect(ferretLabel(names, 'zz-1')).toBe('Zz-1');
    expect(ferretLabel(names, undefined)).toBeUndefined();
  });
});

describe('the names, read once', () => {
  const clientOf = (answer: () => unknown) => {
    const world = askWorld();
    const client = world.client();
    let reads = 0;
    return {
      reads: () => reads,
      client: {
        ...client,
        conditional: async () => {
          reads += 1;
          return { status: 200, etag: '"x"', body: answer() };
        },
      } as never,
    };
  };

  it('is unread, then read, and says so to whoever listens', async () => {
    const names = new FerretNames();
    const { client, reads } = clientOf(() => listed);
    let heard = 0;
    const stop = names.subscribe(() => (heard += 1));
    expect(names.state()).toBe('unread');
    expect(names.getSnapshot().size).toBe(0);
    await names.read(client);
    await names.read(client);
    expect(reads()).toBe(1);
    expect(names.state()).toBe('read');
    expect(names.getSnapshot().size).toBe(2);
    expect(heard).toBe(1);
    stop();
  });

  it('says a failed read failed, keeps the names, and may be asked again', async () => {
    const names = new FerretNames();
    let fail = true;
    const client = {
      ...askWorld().client(),
      conditional: async () => {
        if (fail) throw new Error('down');
        return { status: 200, etag: '"x"', body: listed };
      },
    } as never;
    let heard = 0;
    names.subscribe(() => (heard += 1));
    await names.read(client);
    expect(names.state()).toBe('failed');
    expect(names.getSnapshot().size).toBe(0);
    expect(heard).toBe(1);
    fail = false;
    await names.read(client);
    expect(names.state()).toBe('read');
  });
});
