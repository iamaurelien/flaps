import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { AuthStore } from './auth/store.ts';
import { SimpleWebAuthnService } from './auth/webauthn.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { openDatabase } from './db/sqlite.ts';
import { createLogger } from './logger.ts';

function main(): void {
  let config: Config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configuration error: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const logger = createLogger(config.logLevel);
  if (config.allowPublicBind) {
    logger.warn('public_bind_enabled', { host: config.host });
  }

  const db = openDatabase(config.dataDir);
  const store = new AuthStore(db);
  const app = createApp({
    config,
    logger,
    store,
    webauthn: new SimpleWebAuthnService({ rpId: config.rpId, rpName: config.rpName, origin: config.origin }),
    serveStatic: config.serveStatic,
  });

  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
    logger.info('listening', {
      host: info.address,
      port: info.port,
      origin: config.origin,
      provider: config.provider,
    });
    if (store.countUsers() === 0) {
      logger.warn('setup_required', {
        hint: 'run `npm run approve-setup` (outside Docker) or `docker compose exec flaps node dist/server/cli.js approve-setup` (Docker) to issue a one-time setup token',
      });
    }
  });

  const shutdown = () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
