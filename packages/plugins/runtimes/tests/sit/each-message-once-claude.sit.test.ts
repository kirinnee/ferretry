/**
 * EACH MESSAGE ONCE, AND A DELETED FERRET IS GONE, the whole way for Claude Code's stand-in: the REAL daemon, the REAL `fy` and a REAL terminal.
 * The rows: `support/each-message-rows.ts`.
 */
import { setDefaultTimeout } from 'bun:test';
import { eachMessageRows } from '../support/each-message-rows.ts';
import { scriptedClaude } from '../support/scripted-harness.ts';

setDefaultTimeout(600_000);

eachMessageRows({ name: 'claude-code', skip: false, forgets: true, script: scriptedClaude });
