import { serve } from '@hono/node-server';
import { seedFakeFlights } from '../mock/seed.ts';
import { loadAirports } from './airports.ts';
import { createApp } from './app.ts';
import { AuthStore } from './auth/store.ts';
import { SimpleWebAuthnService } from './auth/webauthn.ts';
import { type Config, ConfigError, loadConfig } from './config.ts';
import { openDatabase } from './db/sqlite.ts';
import { FlightRepo } from './flights/repo.ts';
import { createLogger } from './logger.ts';
import { PushService, PushStore } from './push/service.ts';
import { createRuntime } from './runtime.ts';

async function main(): Promise<void> {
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
  const airports = loadAirports();
  const repo = new FlightRepo(db, airports, Date.now);
  const push = new PushService({
    store: new PushStore(db, Date.now),
    vapid: config.vapid,
    origin: config.origin,
    logger,
  });
  const { lookup, weather, tracker } = createRuntime({
    provider: config.provider,
    db,
    airports,
    repo,
    logger,
    notifier: push,
  });
  if (config.seedFake && config.provider === 'fake') {
    const seeded = await seedFakeFlights(repo, airports, new Date());
    if (seeded > 0) logger.info('fake_flights_seeded', { count: seeded });
  }
  const app = createApp({
    config,
    logger,
    store,
    webauthn: new SimpleWebAuthnService({ rpId: config.rpId, rpName: config.rpName, origin: config.origin }),
    repo,
    airports,
    lookup,
    weather,
    push,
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

  tracker.start();

  const shutdown = () => {
    tracker.stop();
    server.close(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
