/**
 * @ferretry/plugin-writing/contract: the writing prompt's file, wire schemas and default text.
 * Writing owns ONE fact: the prompt the owner sets for every writer of task titles and specs, agenda asks and topic
 * tabs. Board and Asks ship the line that says "follow it"; this plugin ships the prompt itself.
 */
export * from './config.ts';
export * from './prompt.ts';
export * from './wire.ts';
export * from './endpoints.ts';
