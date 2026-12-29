/**
 * EACH MESSAGE ONCE, AND A DELETED FERRET IS GONE, the whole way for the pinned Codex: the REAL daemon, the REAL `fy` and a REAL terminal.
 * The rows: `support/each-message-rows.ts`.
 */
import { setDefaultTimeout } from 'bun:test';
import { eachMessageRows } from '../support/each-message-rows.ts';
import { scriptedCodex, skipCodex } from '../support/scripted-harness.ts';

setDefaultTimeout(600_000);

eachMessageRows({ name: 'codex', skip: skipCodex, forgets: false, script: scriptedCodex });
