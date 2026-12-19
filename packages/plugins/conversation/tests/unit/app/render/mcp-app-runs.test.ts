import { describe, test } from 'bun:test';
import should from 'should';
import { McpAppGrants } from '../../../../app/render/mcp-app-bridge.ts';
import { McpAppRuns } from '../../../../app/render/mcp-app-runs.ts';

const scope = (runId: string) => ({ ferretId: 'f1', runId, serverDigest: 'd'.repeat(16) });

describe('McpAppRuns', () => {
  test('should end the run and clear ITS grants when the ferret is seen stopped, whatever rows are on screen', () => {
    // Arrange
    const grants = new McpAppGrants();
    const runs = new McpAppRuns('f1', grants);
    runs.observe('running');
    const first = runs.runId;
    grants.allow(scope(first), 'show');

    // Act
    const changed = runs.observe('stopped');

    // Assert
    should(changed).be.true();
    should(runs.runId).not.equal(first);
    should(grants.has(scope(first), 'show')).be.false();
  });

  test('should keep grants through working and idle ticks and for a status already seen', () => {
    const grants = new McpAppGrants();
    const runs = new McpAppRuns('f1', grants);
    runs.observe('running');
    grants.allow(scope(runs.runId), 'show');

    should(runs.observe('running')).be.false();
    should(runs.observe('unread')).be.false();
    should(grants.has(scope(runs.runId), 'show')).be.true();
  });

  test('should end a run at an observed new launch, but not at the first sight of a ferret that is starting', () => {
    const grants = new McpAppGrants();
    const fresh = new McpAppRuns('f1', grants);
    should(fresh.observe('starting')).be.false();
    should(fresh.observe('running')).be.false();

    const runs = new McpAppRuns('f1', grants);
    runs.observe('running');
    grants.allow(scope(runs.runId), 'show');
    const before = runs.runId;
    should(runs.observe('starting')).be.true();
    should(grants.has(scope(before), 'show')).be.false();
  });

  test('should end a run once for a stop that is followed by another ended word, and not at a first sight of a stopped ferret', () => {
    const grants = new McpAppGrants();
    const late = new McpAppRuns('f1', grants);
    should(late.observe('stopped')).be.false();

    const runs = new McpAppRuns('f1', grants);
    runs.observe('running');
    should(runs.observe('stopped')).be.true();
    const after = runs.runId;
    should(runs.observe('completed')).be.false();
    should(runs.runId).equal(after);
    // a restart after the stop is a new launch of a run that already ended: nothing more to clear
    should(runs.observe('starting')).be.false();
    should(runs.observe('running')).be.false();
  });

  test('should clear every run of the ferret, and no other ferret, when the page leaves', () => {
    const grants = new McpAppGrants();
    const runs = new McpAppRuns('f1', grants);
    grants.allow(scope('f1#0'), 'show');
    grants.allow({ ferretId: 'f2', runId: 'f2#0', serverDigest: 'd'.repeat(16) }, 'show');

    runs.dispose();

    should(grants.has(scope('f1#0'), 'show')).be.false();
    should(grants.has({ ferretId: 'f2', runId: 'f2#0', serverDigest: 'd'.repeat(16) }, 'show')).be.true();
  });
});
