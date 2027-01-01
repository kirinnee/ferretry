import { AsksChangedV2, AsksPortV2, ANSWER_RIGHT } from '@ferretry/core-asks/contract/v2';
import { FerretChanged, FerretsPort, LaunchParts } from '@ferretry/core-ferrets/contract';
import { cap, GatePort } from '@ferretry/core-gate/contract';
import { definePlugin, panel, route, socket, verb } from '@ferretry/kernel/manifest';
import { AccessPort, DevicesChanged } from '@ferretry/plugin-access/contract';
import { BrowsersPort } from '@ferretry/plugin-browsers/contract';
import { ADD_MACHINE_SLOT, MACHINE_ROW_SLOT, RemotesPort } from '@ferretry/plugin-remotes/contract';
import { TerminalsPort } from '@ferretry/plugin-terminals/contract';
import {
  PaneWords,
  WORKER_AUDIT,
  WorkerAccessChanged,
  WorkerAccessLedger,
  WorkerCommandsLog,
  WorkerPagesLog,
} from './contract/index.ts';

const use = cap('fleet', 'use');
const READ = { skip: 'a read of names, grants and the list of commands; changes nothing' } as const;
const OWN_LINES = {
  skip: 'the service writes the line itself: allowed, refused or ended, each with its ferret',
} as const;
const ACK = { none: 'names, ids, times and sentences of ours; no output of a command' } as const;

/** A ferret's door: its handler refuses everyone else and acts as the ferret the credential names. */
const ferret = { minimum: 'operator', caller: 'any', capability: use, noStore: true } as const;
/** A person's door. */
const person = { minimum: 'operator', caller: 'person', noStore: true } as const;
/** A press: only a device that may do more than read and chat. The passkey is the worker's to judge, so Gate asks for none. */
const press = { ...person, capability: ANSWER_RIGHT } as const;

/**
 * Commands on worker computers (docs/remotes.md, "Commands"): a ferret asks for one worker and a time, the owner says yes on a card with a
 * passkey THE WORKER checks, and until it is over that ferret and the ferrets it started run commands there. Each one is written down before
 * it leaves. The link and the worker's half belong to `remotes`; the grant is the worker's, and what is kept here opens nothing.
 */
export default definePlugin({
  id: 'worker-access',
  title: 'Commands on worker computers',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view', 'command'],

  needs: { remotes: RemotesPort, ferrets: FerretsPort, asks: AsksPortV2, gate: GatePort },
  /** The name each computer was added under. Without Access none was added. A device that was taken away takes its grants along. */
  uses: {
    access: AccessPort,
    /** A live terminal there is one of the ferret's terminals here. */
    terminals: TerminalsPort,
    /** And a web page there is one of its pages here. */
    browsers: BrowsersPort,
  },

  actions: {
    routes: [
      route('GET /v1/worker-access', { ...person, capability: use, audit: READ, guard: ACK }),
      route('GET /v1/worker-access/workers/:worker/commands', {
        ...person,
        capability: use,
        audit: READ,
        guard: 'secrets',
      }),
      route('POST /v1/worker-access/asks/:ask/press', {
        ...press,
        naturallyIdempotent:
          'one press is one number; the same press again is refused by the worker and changes nothing',
        audit: { skip: 'it draws a number and opens nothing' },
        guard: ACK,
      }),
      route('POST /v1/worker-access/asks/:ask/answer', {
        ...press,
        naturallyIdempotent: 'an ask is answered once: a repeat is told that it is gone',
        audit: OWN_LINES,
        guard: ACK,
      }),
      route('POST /v1/worker-access/workers/:worker/press', {
        ...press,
        naturallyIdempotent:
          'one press is one number; the same press again is refused by the worker and changes nothing',
        audit: { skip: 'it draws a number and opens nothing' },
        guard: ACK,
      }),
      route('POST /v1/worker-access/workers/:worker/reaches', {
        ...press,
        naturallyIdempotent: 'the worker takes one signature once; a repeat is refused and changes nothing',
        audit: { record: WORKER_AUDIT.reaches },
        guard: ACK,
      }),
      route('DELETE /v1/worker-access/grants/:worker/:ferret', {
        ...press,
        naturallyIdempotent: 'a grant ends once: a repeat finds none',
        audit: OWN_LINES,
        guard: ACK,
      }),
      route('GET /v1/worker-access/mine', { ...ferret, audit: READ, guard: ACK }),
      route('POST /v1/worker-access/asks', {
        ...ferret,
        naturallyIdempotent: 'one question waits for each ferret and worker: a repeat finds the one that stands',
        audit: { skip: 'it asks and opens nothing' },
        guard: ACK,
      }),
      route('GET /v1/worker-access/runs', { ...ferret, audit: READ, guard: 'secrets' }),
      route('POST /v1/worker-access/runs', {
        ...ferret,
        naturallyIdempotent: 'the run names itself: the same id is the same run, and the worker runs an id once',
        audit: {
          skip: 'each command stands in this plugin’s own list, written before it is sent; the security log gets their number',
        },
        guard: ACK,
      }),
      route('GET /v1/worker-access/runs/:run', { ...ferret, audit: READ, guard: 'secrets' }),
      route('POST /v1/worker-access/terminals', {
        ...ferret,
        capability: cap('terminal', 'use'),
        naturallyIdempotent:
          'the terminal is opened under a name of the ferret’s own, and a second one of that name is refused',
        audit: {
          skip: 'each one stands in this plugin’s own list, written before it is opened; the security log gets their number',
        },
        guard: ACK,
      }),
      route('POST /v1/worker-access/pages', {
        ...ferret,
        capability: cap('browser', 'use'),
        naturallyIdempotent:
          'the page is opened under a name of the ferret’s own, and a second one of that name is refused',
        audit: {
          skip: 'each one stands in this plugin’s own list, written before it is opened; the security log gets their number',
        },
        guard: ACK,
      }),
      route('POST /v1/worker-access/runs/:run/stop', {
        ...ferret,
        naturallyIdempotent: 'a run is stopped once',
        audit: { skip: 'its end is written beside its command' },
        guard: ACK,
      }),
    ],
    sockets: [
      /** The pane of a live terminal comes in here. It knows no ferret: the word it shows is what counts, once and for some seconds. */
      socket('GET /v1/worker-access/terminal-line', {
        minimum: 'operator',
        caller: 'any',
        capability: cap('terminal', 'use'),
        audit: { skip: 'the terminal stands in this plugin’s own list, written before it is opened' },
        guard: {
          none: 'bytes for a pane of this computer; whoever reads that pane gets them with the stored secrets hidden',
        },
      }),
    ],
    cli: [
      verb('remote mine', {
        summary: 'for a ferret: the worker computers that take commands, what each reaches, and whether you may',
        args: [],
        options: [{ flag: '--json', help: 'print the answer as JSON' }],
      }),
      verb('remote ask', {
        summary: 'for a ferret: ask the owner whether you may run commands on a worker computer',
        args: [{ name: 'computer', help: 'its name, or its id when two have one name' }],
        options: [
          { flag: '--for <time>', help: 'for how long, like 30m or 4h (4h when you do not say; 24h at most)' },
          { flag: '--why <text>', help: 'one sentence: what you need it for. The owner reads it', required: true },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('remote run', {
        summary: 'for a ferret: run one command on a worker computer, after the owner said yes',
        args: [
          {
            name: 'computer',
            help: 'the computer; then -- and the command, word for word (no shell reads it)',
            variadic: true,
          },
        ],
        options: [
          { flag: '--dir <folder>', help: 'the folder there to start in (its user’s home folder when you do not say)' },
          { flag: '--keep', help: 'let it run on when nobody reads what it prints' },
          {
            flag: '--out <file>',
            help: 'write what it prints into this file here, byte for byte, in place of showing it',
          },
          { flag: '--json', help: 'print what it printed and how it ended as one JSON document' },
        ],
      }),
      verb('remote read', {
        summary: 'for a ferret: go on reading what a run prints',
        args: [{ name: 'run', help: 'the id of the run (fy remote mine lists them)' }],
        options: [
          {
            flag: '--out <file>',
            help: 'write what it prints into this file here, byte for byte, in place of showing it',
          },
          { flag: '--json', help: 'print what it printed and how it ended as one JSON document' },
        ],
      }),
      verb('remote terminal', {
        summary: 'for a ferret: open a live terminal on a worker computer, after the owner said yes',
        args: [{ name: 'computer', help: 'its name, or its id when two have one name' }],
        options: [
          { flag: '--name <name>', help: 'what you call it: your terminal tools know it by this', required: true },
          { flag: '--dir <folder>', help: 'the folder there to start in (its user’s home folder when you do not say)' },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('remote terminal-line', {
        summary: 'what runs here in a live terminal on a worker computer (Ferretry starts it)',
        args: [{ name: 'file', help: 'where its word stands' }],
        options: [],
      }),
      verb('remote open', {
        summary: 'for a ferret: open a web page on a worker computer, after the owner said yes',
        args: [
          { name: 'computer', help: 'its name, or its id when two have one name' },
          { name: 'url', help: 'the web address, as that computer reaches it' },
        ],
        options: [
          { flag: '--name <name>', help: 'what you call it: your browser tools know it by this', required: true },
          { flag: '--json', help: 'print the answer as JSON' },
        ],
      }),
      verb('remote stop', {
        summary: 'for a ferret: end a run and everything it started there',
        args: [{ name: 'run', help: 'the id of the run' }],
        options: [],
      }),
    ],
  },

  ui: {
    panels: [
      panel(MACHINE_ROW_SLOT, { id: 'commands', order: 10 }),
      panel(ADD_MACHINE_SLOT, { id: 'add-machine', order: 10 }),
    ],
  },

  hooks: { takes: [{ hook: LaunchParts }, { hook: FerretChanged }] },

  /** No ferret reads what other ferrets ran, through any root. */
  privacy: { private: ['ledger.json', 'commands', 'pages', 'pane-words'] },
  data: {
    state: [WorkerAccessLedger, WorkerCommandsLog, WorkerPagesLog, PaneWords],
    publishes: [WorkerAccessChanged],
    subscribes: [DevicesChanged, AsksChangedV2],
  },
});
