/**
 * The Moves classifier's reading of a shell command, offered to a consumer that must judge a command by the same rules
 * (Warden's command prompts). It answers "what would losing this command in flight cost", and a consumer that asks a
 * different question (is it safe to approve) applies its OWN further rules on top: the classifier is never the whole answer.
 */
export { type CommandReading, classifyCommand } from './command-safety/command-classifier.ts';
export type { InflightVerdict } from './command-safety/verdict.ts';
