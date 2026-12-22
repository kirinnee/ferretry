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
    gone: new Set<string>(),
    rows: saved,
    writes: 0,
    logs: [] as string[],
  };
  const ports: McpBehindPorts = {
    ferret: async id => state.ferrets.get(id),
    serverGone: async server => state.gone.has(server),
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

  it('should drop a server that is gone or signed out, and its ferret once nothing else is missed', async () => {
    const w = world();
    await miss(w.behind, 'linear', ['a', 'b']);
    await miss(w.behind, 'github', ['a']);
    w.state.gone.add('github');
    should(await w.behind.list()).eql([
      { ferret: 'a', servers: ['linear'] },
      { ferret: 'b', servers: ['linear'] },
    ]);
    w.state.gone.add('linear');
    should(await w.behind.list()).eql([]);
    should(w.state.rows).eql({});
  });

  it('should keep a server it cannot prove gone', async () => {
    const w = world({
      serverGone: async () => {
        throw new Error('mcp is off');
      },
    });
    await miss(w.behind, 'linear', ['a']);
    should(await w.behind.list()).eql([{ ferret: 'a', servers: ['linear'] }]);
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
      serverGone: async () => {
        reads += 1;
        return reads === 1;
      },
    });
    await miss(w.behind, 'linear', ['a']);
    should(await w.behind.list()).eql([{ ferret: 'a', servers: ['linear'] }]);
    should(reads).equal(2);
  });
});
