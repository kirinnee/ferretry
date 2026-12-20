import { describe, it } from 'bun:test';
import should from 'should';
import { apiHostOf, type HarnessFacts } from '../../contract/index.ts';

const facts = { displayName: 'X' } as unknown as HarnessFacts;

describe('the provider host a harness names', () => {
  it('should be the host its facts name', () => {
    should(apiHostOf({ ...facts, apiHost: 'api.example.com' } as HarnessFacts)).equal('api.example.com');
  });

  it('should be nothing when the facts name none, or name something that is not a host name', () => {
    should(apiHostOf(undefined)).be.undefined();
    should(apiHostOf(facts)).be.undefined();
    should(apiHostOf({ ...facts, apiHost: 'https://a.example/x' } as HarnessFacts)).be.undefined();
    should(apiHostOf({ ...facts, apiHost: 5 } as unknown as HarnessFacts)).be.undefined();
  });
});
