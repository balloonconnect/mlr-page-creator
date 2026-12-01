// Starts the fixture website and the capture service for UI tests; prints {fixture, port, code} as JSON.
import { startFixture } from './fixture/site';
import { startServer } from '../src/server';
const fx = await startFixture();
const srv = await startServer({ port: 0, quiet: true, pairingCode: 'UITEST-0001' });
console.log(JSON.stringify({ fixture: fx.url, port: srv.port, code: 'UITEST-0001' }));
process.on('SIGTERM', async () => { await srv.close(); await fx.close(); process.exit(0); });
setInterval(() => undefined, 1 << 30);
