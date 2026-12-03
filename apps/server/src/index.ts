import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';

const DEFAULT_PORT = 8787;
const HOST = '127.0.0.1'; // local only: the extension and dashboard run on this machine

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`SCENEWRIGHT_PORT must be an integer between 1 and 65535, got "${raw}"`);
  }
  return port;
}

async function main(): Promise<void> {
  const port = readPort(process.env.SCENEWRIGHT_PORT);
  const dbPath = process.env.SCENEWRIGHT_DB ?? join(homedir(), '.scenewright', 'scenewright.db');
  const app = buildApp({ dbPath, logger: { level: process.env.LOG_LEVEL ?? 'info' } });

  const shutdown = (signal: string): void => {
    app.log.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        app.log.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await app.listen({ host: HOST, port });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
