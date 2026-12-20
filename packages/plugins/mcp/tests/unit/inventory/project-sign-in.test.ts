import { describe, it } from 'bun:test';
import { mcpProjectSubject } from '../../../contract/index.ts';
import should from 'should';
import { combinedMcpOAuthServers, ProjectMcpOAuthServers } from '../../../daemon/lib/inventory/project-sign-in.ts';
import {
  BROKEN,
  documents,
  FOLDERS,
  knownFolders,
  MemoryDocuments,
  PROJECT,
  PROJECT_KEY,
  WORKTREE,
} from './support.ts';

const DOCS_URL = 'https://docs.example.com/mcp?team=1';

describe('ProjectMcpOAuthServers', () => {
  it('should offer each project web server once, under its project subject, as one that MAY sign in', async () => {
    // Arrange — the worktree carries a copy with a different address; the project's own file wins.
    const files = documents();
    files.set(`${WORKTREE}/.mcp.json`, { mcpServers: { docs: { url: 'https://moved.example.com/mcp' } } });
    const servers = new ProjectMcpOAuthServers(knownFolders([...FOLDERS].reverse()), new MemoryDocuments(files));

    // Act
    const listed = await servers.list();

    // Assert
    should(listed).deepEqual([
      {
        component: mcpProjectSubject('docs', PROJECT_KEY),
        url: DOCS_URL,
        auth: 'oauth',
        optional: true,
        origin: { kind: 'repo', name: 'app' },
      },
      {
        component: mcpProjectSubject('linear', PROJECT_KEY),
        url: 'https://mcp.linear.app/mcp',
        auth: 'oauth',
        optional: true,
        origin: { kind: 'repo', name: 'app' },
      },
    ]);
  });

  it('should carry a server’s hand-registered client from .mcp.json into the sign-in', async () => {
    // Arrange
    const files = documents();
    files.set(`${PROJECT}/.mcp.json`, {
      mcpServers: {
        phoebe: { type: 'http', url: 'https://phoebe.example/mcp', oauth: { clientId: 'hand-1', callbackPort: 8123 } },
      },
    });
    const servers = new ProjectMcpOAuthServers(knownFolders(FOLDERS), new MemoryDocuments(files));

    // Act
    const listed = await servers.list();

    // Assert
    should(listed.find(server => server.component === mcpProjectSubject('phoebe', PROJECT_KEY))).containEql({
      client: { clientId: 'hand-1', callbackPort: 8123 },
    });
  });

  it('should not swallow a failure to read the project’s .mcp.json that is not an unreadable document', async () => {
    // Arrange — a disk that fails, as opposed to a file that does not parse.
    const defect = new Error('EIO: the disk is gone');
    const servers = new ProjectMcpOAuthServers(knownFolders(FOLDERS), {
      read: async () => {
        throw defect;
      },
    });

    // Act
    const failure = await servers.list().catch((error: unknown) => error);

    // Assert
    should(failure).equal(defect);
  });

  it('should list nothing for a project file it cannot read, and join both kinds of target', async () => {
    // Arrange
    const files = documents();
    files.set(`${PROJECT}/.mcp.json`, BROKEN);
    const combined = combinedMcpOAuthServers(
      { list: async () => [{ component: 'linear', url: 'https://mcp.linear.app/mcp', auth: 'oauth' }] },
      new ProjectMcpOAuthServers(knownFolders(FOLDERS), new MemoryDocuments(files)),
    );

    // Act / Assert
    should((await combined.list()).map(server => server.component)).deepEqual(['linear']);
  });
});
