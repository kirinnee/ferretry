import { describe, it } from 'bun:test';
import should from 'should';
import { adminTokenPath, daemonRunPath, explicitHome, resolveHome } from '../../src/lib/home.ts';

describe('resolveHome', () => {
  it('should default to the dot-product directory under the user home', () => {
    should(resolveHome('/home/a', undefined, 'ferretry')).equal('/home/a/.ferretry');
    should(resolveHome('/home/a', '  ', 'ferretry')).equal('/home/a/.ferretry');
  });

  it('should take an absolute FY_HOME, trimmed', () => {
    should(resolveHome('/home/a', ' /srv/fy ', 'ferretry')).equal('/srv/fy');
  });

  it('C-100: should spell FY_HOME as the daemon does, trailing slashes dropped, so both name one directory', () => {
    should(resolveHome('/home/a', '/srv/fy//', 'ferretry')).equal('/srv/fy');
  });

  it('should refuse a relative FY_HOME and a relative user home', () => {
    should(() => resolveHome('/home/a', 'relative/fy', 'ferretry')).throw('FY_HOME must be an absolute path');
    should(() => resolveHome('home/a', undefined, 'ferretry')).throw('the user home directory is not an absolute path');
  });
});

describe('the two daemon documents a client reads', () => {
  it('should place the admin token and the kernel run record under the home', () => {
    should(adminTokenPath('/h')).equal('/h/state/gate/admin-token');
    should(daemonRunPath('/h')).equal('/h/run/daemon.json');
  });
});

describe('explicitHome', () => {
  it('should name the home, and the command that starts its daemon, only when FY_HOME is present and not blank', () => {
    should(explicitHome({ FY_HOME: '/srv/fy' }, '/srv/fy', 'fy')).deepEqual({
      home: '/srv/fy',
      startCommand: 'fy daemon start',
    });
    should(explicitHome({ FY_HOME: ' /srv/fy ' }, '/srv/fy', 'ferret')).deepEqual({
      home: '/srv/fy',
      startCommand: 'ferret daemon start',
    });
    // A ferret's pane is told so, by its own ferret id or credential; a person's answer keeps its exact shape.
    should(explicitHome({ FY_HOME: '/srv/fy', FY_SESSION_ID: 'lead-1' }, '/srv/fy', 'fy')).deepEqual({
      home: '/srv/fy',
      startCommand: 'fy daemon start',
      ferret: true,
    });
    should(explicitHome({ FY_HOME: '' }, '/home/a/.ferretry', 'fy')).be.undefined();
    should(explicitHome({ FY_HOME: '  ' }, '/home/a/.ferretry', 'fy')).be.undefined();
    should(explicitHome({}, '/home/a/.ferretry', 'fy')).be.undefined();
  });
});
