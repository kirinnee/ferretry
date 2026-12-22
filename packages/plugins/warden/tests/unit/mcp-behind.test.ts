import { describe, it } from 'bun:test';
import should from 'should';
import { type BehindRead, McpBehind, type McpBehindPorts } from '../../daemon/lib/mcp-behind.ts';

type Rows = Readonly<Record<string, readonly string[]>>;

const running: BehindRead = { state: 'idle' };

function world(overrides: Partial<McpBehindPorts> = {}, saved: Rows = {}) {
  const state = {
    ferrets: new Map<string, BehindRead>([
      ['a', running],
      ['b', running],
    ]),
    connections: new Map<string, string>([
      ['linear', 'signed-in'],
      ['github', 'signed-in'],
    ]),
    reads: 0,
    rows: saved,
    writes: 0,
    logs: [] as string[],
  };
  const ports: McpBehindPorts = {
    ferret: async id => state.ferrets.get(id),
    connections: async () => {
      state.reads += 1;
      return [...state.connections].map(([component, state]) => ({ component, state }));
    },
    store: {
      read: async () => state.rows,
      write: async rows => {
        state.writes += 1;
        state.rows = rows;
      },
    },
    log: event => state.logs.push(event),
    ...overrides,
  };
  return { state, ports, behind: new McpBehind(ports) };
}

const miss = async (list: McpBehind, server: string, ferrets: readonly string[]): Promise<void> =>
  await list.behind({ server, reason: 'signed-in', ferrets: [...ferrets] });

describe('McpBehind', () => {
  it('should list each ferret with the servers it misses, once, by name only', async () => {
    const w = world();
    await miss(w.behind, 'linear', ['b', 'a', 'a']);
    await miss(w.behind, 'linear', ['a']);
    await miss(w.behind, 'github', ['a']);
    should(await w.behind.list()).eql([
      { ferret: 'a', servers: ['github', 'linear'] },
      { ferret: 'b', servers: ['linear'] },
    ]);
  });

  it('should keep an interactive ferret listed over many reads while it runs and still misses the server', async () => {
    const w = world();
    await miss(w.behind, 'linear', ['a']);
    for (const state of ['idle', 'working', 'starting', 'idle', 'working']) {
      w.state.ferrets.set('a', { state });
      should(await w.behind.list()).eql([{ ferret: 'a', servers: ['linear'] }]);
    }
  });

  it('should write nothing when a read changes nothing', async () => {
    const w = world();
    await miss(w.behind, 'linear', ['a']);
    const writes = w.state.writes;
    await w.behind.list();
    await w.behind.list();
    should(w.state.writes).eql(writes);
  });

  it('should drop a ferret that stopped or is gone, and keep one it cannot read, unlisted', async () => {
    const w = world();
    w.state.ferrets.set('stopped', { state: 'stopped' });
    w.state.ferrets.set('gone', 'gone');
    await miss(w.behind, 'linear', ['a', 'stopped', 'gone', 'unreadable']);
    should(await w.behind.list()).eql([{ ferret: 'a', servers: ['linear'] }]);
    should(Object.keys(w.state.rows).sort()).eql(['a', 'unreadable']);
    w.state.ferrets.set('unreadable', running);
    should(await w.behind.list()).eql([
      { ferret: 'a', servers: ['linear'] },
      { ferret: 'unreadable', servers: ['linear'] },
    ]);
  });

  it('should drop a ferret that launched again, and keep the others', async () => {
    const w = world();
    await miss(w.behind, 'linear', ['a', 'b']);
    await w.behind.launched('a');
    await w.behind.launched('never-listed');
    should(await w.behind.list()).eql([{ ferret: 'b', servers: ['linear'] }]);
    should(w.state.rows).eql({ b: ['linear'] });
  });

  it('should drop a server only when its connection is gone, and its ferret once nothing else is missed', async () => {
    const w = world();
    await miss(w.behind, 'linear', ['a', 'b']);
    await miss(w.behind, 'github', ['a']);
    w.state.connections.delete('github');
    should(await w.behind.list()).eql([
      { ferret: 'a', servers: ['linear'] },
      { ferret: 'b', servers: ['linear'] },
    ]);
    w.state.connections.delete('linear');
    should(await w.behind.list()).eql([]);
    should(w.state.rows).eql({});
  });

  it('should keep a row hidden while its server needs a sign-in, and show it again after the sign-in', async () => {
    const w = world();
    await miss(w.behind, 'linear', ['a', 'b']);
    await miss(w.behind, 'github', ['a']);
    w.state.connections.set('linear', 'needs-sign-in');
    should(await w.behind.list()).eql([{ ferret: 'a', servers: ['github'] }]);
    should(w.state.rows).eql({ a: ['github', 'linear'], b: ['linear'] });
    w.state.connections.set('linear', 'signed-in');
    should(await w.behind.list()).eql([
      { ferret: 'a', servers: ['github', 'linear'] },
      { ferret: 'b', servers: ['linear'] },
    ]);
    // a restart in the window forgets nothing either
    w.state.connections.set('linear', 'needs-sign-in');
    should(await new McpBehind(w.ports).list()).eql([{ ferret: 'a', servers: ['github'] }]);
    should(w.state.rows).eql({ a: ['github', 'linear'], b: ['linear'] });
  });

  it('should read the connections once for the whole list, and not at all with nothing listed', async () => {
    const w = world();
    should(await w.behind.list()).eql([]);
    should(w.state.reads).equal(0);
    await miss(w.behind, 'linear', ['a', 'b']);
    await miss(w.behind, 'github', ['a']);
    await w.behind.list();
    should(w.state.reads).equal(1);
  });

  it('should drop nothing and hide nothing when the connections cannot be read', async () => {
    for (const read of [
      async () => undefined,
      async () => {
        throw new Error('mcp is off');
      },
    ]) {
      const w = world({ connections: read });
      await miss(w.behind, 'linear', ['a']);
      should(await w.behind.list()).eql([{ ferret: 'a', servers: ['linear'] }]);
    }
  });

  it('should drop nothing and hide nothing when only the second read of a missing server fails', async () => {
    let reads = 0;
    const w = world({
      connections: async () => {
        reads += 1;
        if (reads > 1) throw new Error('mcp is busy');
        return [{ component: 'github', state: 'needs-sign-in' }];
      },
    });
    await miss(w.behind, 'linear', ['a']);
    await miss(w.behind, 'github', ['a']);
    should(await w.behind.list()).eql([{ ferret: 'a', servers: ['github', 'linear'] }]);
    should(w.state.rows).eql({ a: ['github', 'linear'] });
  });

  it('should keep what is listed across a daemon restart, and read the ferret again then', async () => {
    const w = world();
    await miss(w.behind, 'linear', ['a', 'b']);
    const again = new McpBehind(w.ports);
    w.state.ferrets.set('b', { state: 'stopped' });
    should(await again.list()).eql([{ ferret: 'a', servers: ['linear'] }]);
  });

  it('should ignore damaged saved names', async () => {
    const w = world({}, { a: ['', 'linear'], b: [''], c: [3 as unknown as string] });
    should(await w.behind.list()).eql([{ ferret: 'a', servers: ['linear'] }]);
  });

  it('should not bring back a saved row for a ferret that launched before the rows were read', async () => {
    const w = world({}, { a: ['linear'], b: ['linear'] });
    await w.behind.launched('a');
    should(await w.behind.list()).eql([{ ferret: 'b', servers: ['linear'] }]);
    should(w.state.rows).eql({ b: ['linear'] });
  });

  it('should keep an event that arrived while the saved rows were unreadable, and never write over them', async () => {
    let readable = false;
    const w = world(
      {
        store: {
          read: async () => {
            if (!readable) throw new Error('unreadable');
            return { b: ['linear'] };
          },
          write: async rows => {
            w.state.rows = rows;
            w.state.writes += 1;
          },
        },
      },
      { b: ['linear'] },
    );
    await miss(w.behind, 'github', ['a']);
    should(w.state.writes).eql(0);
    should(w.state.logs).eql(['warden.mcp_behind_unread']);
    await miss(w.behind, 'github', ['a']);
    should(w.state.logs).eql(['warden.mcp_behind_unread']);
    readable = true;
    should(await w.behind.list()).eql([
      { ferret: 'a', servers: ['github'] },
      { ferret: 'b', servers: ['linear'] },
    ]);
    await miss(w.behind, 'github', ['a']);
    should(w.state.rows).eql({ a: ['github'], b: ['linear'] });
  });

  it('should say once that a write failed and keep listing from memory', async () => {
    const w = world({
      store: {
        read: async () => ({}),
        write: async () => {
          throw new Error('disk full');
        },
      },
    });
    await miss(w.behind, 'linear', ['a']);
    await miss(w.behind, 'github', ['a']);
    should(w.state.logs).eql(['warden.mcp_behind_unsaved']);
    should(await w.behind.list()).eql([{ ferret: 'a', servers: ['github', 'linear'] }]);
  });

  it('should leave a ferret that cannot be read unlisted while its row stays', async () => {
    const w = world({
      ferret: async () => {
        throw new Error('ferrets is busy');
      },
    });
    await miss(w.behind, 'linear', ['a']);
    should(await w.behind.list()).eql([]);
    should(w.state.rows).eql({ a: ['linear'] });
  });

  it('should save the drop of a stale row at once, so a second restart cannot bring it back', async () => {
    const w = world({}, { a: ['linear'] });
    await w.behind.launched('a');
    should(w.state.rows).eql({});
    const again = new McpBehind(w.ports);
    should(await again.list()).eql([]);
  });

  it('should keep a row when a first read says the server is gone and the read again says it is not (a sign-in finished meanwhile)', async () => {
    let reads = 0;
    const w = world({
      connections: async () => {
        reads += 1;
        return reads === 1 ? [] : [{ component: 'linear', state: 'signed-in' }];
      },
    });
    await miss(w.behind, 'linear', ['a']);
    should(await w.behind.list()).eql([{ ferret: 'a', servers: ['linear'] }]);
    should(reads).equal(2);
  });

  it('should write nothing for an event that adds nothing, and write again what an earlier write lost', async () => {
    let failing = true;
    const w = world({
      store: {
        read: async () => ({}),
        write: async rows => {
          w.state.writes += 1;
          if (failing) throw new Error('disk full');
          w.state.rows = rows;
        },
      },
    });
    await miss(w.behind, 'linear', ['a']);
    should(w.state.writes).equal(1);
    await miss(w.behind, 'linear', ['a']);
    should(w.state.writes).equal(2);
    failing = false;
    await miss(w.behind, 'linear', ['a']);
    should(w.state.writes).equal(3);
    should(w.state.rows).eql({ a: ['linear'] });
    for (let again = 0; again < 40; again += 1) await miss(w.behind, 'linear', ['a']);
    should(w.state.writes).equal(3);
  });

  it('should save an event that arrived before the rows could be read once they can be', async () => {
    let readable = false;
    const w = world({
      store: {
        read: async () => {
          if (!readable) throw new Error('unreadable');
          return {};
        },
        write: async rows => {
          w.state.rows = rows;
          w.state.writes += 1;
        },
      },
    });
    await miss(w.behind, 'linear', ['a']);
    should(w.state.writes).equal(0);
    readable = true;
    await miss(w.behind, 'linear', ['a']);
    should(w.state.rows).eql({ a: ['linear'] });
    should(w.state.writes).equal(1);
  });
});
