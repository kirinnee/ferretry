import { describe, it } from 'bun:test';
import should from 'should';
import { isHarnessCommand } from '../../../contract/index.ts';

/**
 * A command of the harness is never typed a second time, and a message that only begins with a slash is an ordinary one:
 * the two mistakes are a command that runs twice and a message that is not tried again.
 */
describe('isHarnessCommand', () => {
  it.each(['/compact', '  /cost', '/model opus', '/mcp__files__list now', '/plugin:review 12', '/clear\nand go on'])(
    'knows %j as a command',
    text => {
      should(isHarnessCommand(text)).be.true();
    },
  );

  it.each(['/home/me/notes.md is the file', '/ compact', '/2 is half', 'please run /compact', 'hello', ''])(
    'leaves %j an ordinary message',
    text => {
      should(isHarnessCommand(text)).be.false();
    },
  );
});
