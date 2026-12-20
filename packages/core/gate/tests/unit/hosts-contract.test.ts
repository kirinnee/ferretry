import { describe, expect, test } from 'bun:test';
import {
  AUDIT_KEPT_KINDS,
  AUDIT_KINDS,
  HOST_GRANT,
  HOST_GRANTS,
  HostIdSchema,
  HostKeySchema,
  HostNameSchema,
  isReservedActorPhrase,
  LinkedHostSchema,
  LinkedHostViewSchema,
} from '../../contract/index.ts';

describe('what a paired host holds', () => {
  test('is the one grant tails.link, and nothing a route can name', () => {
    // Arrange + Act + Assert
    expect(HOST_GRANT).toBe('tails.link');
    expect(HOST_GRANTS).toEqual(['tails.link']);
  });

  test('a host is shown without its key, and its record refuses anything it does not name', () => {
    // Arrange
    const host = {
      id: 'host-1',
      name: 'box',
      key: 'A'.repeat(44),
      pairedAt: '2026-12-19T08:00:00.000Z',
      local: false,
    };

    // Act
    const { key: _key, ...shown } = host;
    const view = LinkedHostViewSchema.parse(shown);

    // Assert
    expect(view).not.toHaveProperty('key');
    expect(LinkedHostViewSchema.safeParse(host).success).toBe(false);
    expect(LinkedHostSchema.safeParse({ ...host, grants: ['fleet.use'] }).success).toBe(false);
  });

  test.each(['host-1', 'a.b_c-D', 'x'.repeat(64)])('accepts the id %s', id => {
    expect(HostIdSchema.safeParse(id).success).toBe(true);
  });

  test.each(['', 'a/b', 'host 1', 'x'.repeat(65), '../x'])(
    'refuses the id %p (a "/" would break the forward name)',
    id => {
      expect(HostIdSchema.safeParse(id).success).toBe(false);
    },
  );

  test('a key is unpadded base64url and bounded', () => {
    expect(HostKeySchema.safeParse('A'.repeat(44)).success).toBe(true);
    expect(HostKeySchema.safeParse(`${'A'.repeat(44)}=`).success).toBe(false);
    expect(HostKeySchema.safeParse('A'.repeat(300)).success).toBe(false);
  });

  test('a host name is one bounded line, and "a linked host" is a name only the log may use', () => {
    expect(HostNameSchema.safeParse('x'.repeat(65)).success).toBe(false);
    expect(HostNameSchema.safeParse('two\nlines').success).toBe(false);
    expect(isReservedActorPhrase('A Linked Host')).toBe(true);
  });

  test('pairing and revoking a host are kept past rotation, and a link is only activity', () => {
    expect(AUDIT_KEPT_KINDS).toContain(AUDIT_KINDS['host.paired']);
    expect(AUDIT_KEPT_KINDS).toContain(AUDIT_KINDS['host.revoked']);
    expect(AUDIT_KEPT_KINDS).not.toContain(AUDIT_KINDS['host.linked']);
  });
});
