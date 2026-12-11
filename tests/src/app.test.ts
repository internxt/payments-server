import { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app';
import { loadConfig } from '../../src/config';
import { type Dependencies } from '../../src/dependencies';
import { createRouteGuards } from '../../src/plugins/route-guards';
import { createTestServices } from './helpers/services-factory';

const PROXY_ADDRESS = '10.0.0.1';
const CLIENT_ADDRESS = '203.0.113.5';

const buildAppTrustingProxies = async (trustProxy?: string): Promise<FastifyInstance> => {
  const config = { ...loadConfig(), TRUST_PROXY: trustProxy };
  const deps = { ...createTestServices(), config, routeGuards: createRouteGuards(config) } as unknown as Dependencies;
  const app = await buildApp(deps);
  app.get('/client-ip', async (request) => ({ ip: request.ip }));
  await app.ready();
  return app;
};

const getClientIp = async (app: FastifyInstance): Promise<string> => {
  const response = await app.inject({
    method: 'GET',
    url: '/client-ip',
    remoteAddress: PROXY_ADDRESS,
    headers: { 'x-forwarded-for': CLIENT_ADDRESS },
  });
  return response.json().ip;
};

describe('Identifying the client of a request', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  test('When the request comes through a trusted proxy, then the client is the address the proxy forwarded', async () => {
    app = await buildAppTrustingProxies('uniquelocal');

    expect(await getClientIp(app)).toBe(CLIENT_ADDRESS);
  });

  test('When the request comes from an address that is not a trusted proxy, then the forwarded address is ignored', async () => {
    app = await buildAppTrustingProxies('192.168.0.0/16');

    expect(await getClientIp(app)).toBe(PROXY_ADDRESS);
  });

  test('When no proxy is trusted, then the forwarded address is ignored', async () => {
    app = await buildAppTrustingProxies(undefined);

    expect(await getClientIp(app)).toBe(PROXY_ADDRESS);
  });
});
