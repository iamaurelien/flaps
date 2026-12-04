import { AuthStore } from './auth/store.ts';
import { ConfigError, loadConfig } from './config.ts';
import { openDatabase } from './db/sqlite.ts';
import { generateVapidKeys } from './push/vapid.ts';

function run(): void {
  const command = process.argv[2];
  if (command === 'generate-vapid') {
    const keys = generateVapidKeys();
    process.stdout.write(`FLAPS_VAPID_PUBLIC_KEY=${keys.publicKey}\n`);
    process.stdout.write(`FLAPS_VAPID_PRIVATE_KEY=${keys.privateKey}\n`);
    process.stdout.write('# Set FLAPS_VAPID_SUBJECT to your https:// ORIGIN or a mailto: address.\n');
    return;
  }

  if (command !== 'approve-setup') {
    process.stderr.write('Usage: npm run approve-setup | npm run generate-vapid\n');
    process.exit(1);
  }

  let dataDir: string;
  try {
    dataDir = loadConfig().dataDir;
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Configuration error: ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const store = new AuthStore(openDatabase(dataDir));
  try {
    if (store.countUsers() > 0) {
      process.stderr.write('Refused: owner account is already initialized (single-user app).\n');
      process.exit(1);
    }
    const { token, expiresAt } = store.issueSetupToken();
    process.stdout.write(`One-time setup token (valid 15 min, until ${new Date(expiresAt).toISOString()}):\n`);
    process.stdout.write(`${token}\n`);
  } finally {
    store.close();
  }
}

run();
