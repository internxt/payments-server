import { loadConfig } from '../../src/config';

describe('Loading the config', () => {
  const originalTrustProxy = process.env.TRUST_PROXY;

  afterEach(() => {
    if (originalTrustProxy === undefined) {
      delete process.env.TRUST_PROXY;
    } else {
      process.env.TRUST_PROXY = originalTrustProxy;
    }
  });

  test('When the trusted proxies are not set, then the config has no trusted proxies', () => {
    delete process.env.TRUST_PROXY;

    expect(loadConfig().TRUST_PROXY).toBeUndefined();
  });

  test('When the trusted proxies are a list of addresses, then the config keeps them as they are', () => {
    process.env.TRUST_PROXY = 'uniquelocal, 203.0.113.0/24';

    expect(loadConfig().TRUST_PROXY).toBe('uniquelocal, 203.0.113.0/24');
  });

  test('When the trusted proxies are a hop count, then loading the config fails', () => {
    process.env.TRUST_PROXY = ' 2 ';

    expect(() => loadConfig()).toThrow('TRUST_PROXY does not accept a hop count');
  });

  test('When the trusted proxies mix addresses with a hop count, then loading the config fails', () => {
    process.env.TRUST_PROXY = '10.0.0.0/8, 2';

    expect(() => loadConfig()).toThrow('TRUST_PROXY does not accept a hop count');
  });
});
