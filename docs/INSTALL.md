# Installing Flaps

Flaps is one Docker container (Node 24, SQLite) behind an HTTPS reverse proxy. This guide targets a
Linux host with Docker and the Compose v2 plugin; all paths are relative to the clone directory.
`flaps.example.com` is a placeholder: replace it with your own domain.

## Prerequisites

- Docker Engine with the Compose v2 plugin (`docker compose`).
- A domain pointing at the host, served over **HTTPS** by a reverse proxy already running there
  (Caddy, nginx, ...). Passkeys need a secure context: `https://` is mandatory for anything other
  than `localhost`. Flaps does not terminate TLS itself; your proxy does.
- The `sqlite3` command line on the host, for backups (optional, see [Backup](#5-backup)).
- No Docker? See [Run without Docker](#10-run-without-docker); the configuration, proxy and backup
  sections still apply.

## 1. Get the code

Fork the repository on GitHub, then clone your fork (a plain clone works if you only want to run it):

```bash
git clone https://github.com/<your-user>/flaps.git
cd flaps
```

## 2. Configure

```bash
cp .env.example .env
```

Edit `.env`. Every variable is documented in [.env.example](../.env.example); the ones that matter for
a public installation:

| Variable | Value for a public installation |
|---|---|
| `ORIGIN` | `https://flaps.example.com`, exactly as opened in the browser, no trailing slash |
| `RP_ID` | `flaps.example.com`: the `ORIGIN` hostname or a parent domain of it |
| `COOKIE_SECURE` | `true`, or remove the line (defaults to `true` for a non-localhost origin; `false` is refused) |
| `TRUSTED_PROXIES` | Addresses allowed to set `X-Forwarded-For`, see the proxy options below |
| `FLAPS_PROVIDER` | `fake` (offline, deterministic) or `adsblol` (live ADS-B + server-side `api.adsbdb.com` route suggestions, cached, 400 req/UTC day max) |
| `SESSION_TTL_DAYS`, `LOG_LEVEL`, `RP_NAME` | Optional |

`docker-compose.yml` sets `HOST`, `PORT`, `ALLOW_PUBLIC_BIND` and `DATA_DIR` for the container (they
override `.env` there): keep their `.env.example` values, they only matter outside Docker. Complete
reference for the remaining variables, all read by the server unless noted:

| Variable | Default | Role |
|---|---|---|
| `HOST` | `127.0.0.1` | Bind address; a public or wildcard address is refused without `ALLOW_PUBLIC_BIND=1` |
| `PORT` | `8791` | Listening port |
| `ALLOW_PUBLIC_BIND` | `0` | Allow a public or wildcard bind; `docker-compose.yml` sets `1` and `HOST=0.0.0.0` for the container |
| `DATA_DIR` | `./data` (`/app/data` in the container) | Directory of `flaps.db` (SQLite, WAL); created if missing |
| `STATIC_DIR` | `./dist/web` (`/app/dist/web` in the image, set by the `Dockerfile`) | Built web app served by the server when `SERVE_STATIC=true`; keep unset |
| `SERVE_STATIC` | `true` | Serve the web app from the server process; `false` only with the Vite dev server (`npm run dev`) |
| `FLAPS_DATA_DIR` | `./data` | Read by `docker-compose.yml` only, not by the app: host directory mounted as `/app/data`. The backup and rollback commands below assume the default |
| `FLAPS_SEED_FAKE` | `0` | Development and demos only: with `FLAPS_PROVIDER=fake`, insert the 12 deterministic flights at startup (idempotent). Never set it in a real installation |
| `FLAPS_NOW` | unset | Development and tests only: freezes the clock of the `fake` provider (ISO 8601 date, e.g. `2026-06-15T12:00:00.000Z`) for deterministic tests and screenshots. Never set it in a real installation |
| `FLAPS_VAPID_PUBLIC_KEY` | unset | Optional Web Push VAPID public key (P-256 base64url). Generate with `npm run generate-vapid` or `docker compose exec flaps node dist/server/cli.js generate-vapid` |
| `FLAPS_VAPID_PRIVATE_KEY` | unset | Optional Web Push VAPID private key (32-byte scalar base64url). Must be set together with public key and subject; never commit |
| `FLAPS_VAPID_SUBJECT` | unset | Optional VAPID contact URI (`https://flaps.example.com` or `mailto:...`). Required when VAPID keys are set |

The container runs as the unprivileged `node` user (uid 1000). The data directory must be writable by it:

```bash
mkdir -p data
sudo chown 1000:1000 data   # skip if your own uid is 1000
```

## 3. Reverse proxy

Pick one of the two usual layouts.

### Option A: port bound to loopback (proxy on the host, default compose file)

`docker-compose.yml` publishes `127.0.0.1:8791`. In `.env`:

```
TRUSTED_PROXIES=127.0.0.1,::1,172.16.0.0/12
```

Docker routes published ports through its bridge, so the app sees the proxy as the bridge gateway
(`172.x.x.x` on default installations), not as `127.0.0.1`; the third entry covers that.

Caddy (host binary):

```
flaps.example.com {
    reverse_proxy 127.0.0.1:8791
}
```

nginx:

```nginx
server {
    listen 443 ssl;
    server_name flaps.example.com;

    ssl_certificate     /etc/letsencrypt/live/flaps.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/flaps.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8791;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### Option B: shared Docker network (proxy in a container)

Join the network your proxy container already uses, for example through a `docker-compose.override.yml`:

```yaml
services:
  flaps:
    networks: [proxy]

networks:
  proxy:
    external: true   # replace with the name of the existing network
```

In `.env`, trust that network: `docker network inspect <network>` prints its subnet.

```
TRUSTED_PROXIES=172.20.0.0/16
```

The proxy now reaches the app as `flaps:8791` (Caddy: `reverse_proxy flaps:8791`). nginx resolves
container names only through Docker's resolver:

```nginx
location / {
    resolver 127.0.0.11 valid=10s;
    set $flaps http://flaps:8791;
    proxy_pass $flaps;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

The loopback port binding of the base file stays active; it is handy for `curl` checks from the host
and is not reachable from outside.

## 4. Build, start, enroll the passkey

```bash
docker compose build
docker compose up -d
curl -f http://127.0.0.1:8791/healthz   # {"ok":true,...}
```

Flaps is single-user: the owner is created by registering a passkey with a one-time setup token,
generated inside the running container (valid 15 minutes):

```bash
docker compose exec flaps node dist/server/cli.js approve-setup
```

Open `https://flaps.example.com`, paste the token, pick a display name and create the passkey.
The command refuses to run once an owner exists; a lost passkey means starting over with an empty
database (or a backup), by design.

## 5. Backup

Everything lives in `data/flaps.db` (SQLite, WAL mode). Never copy a live WAL database with `cp`:
the latest pages may still sit in `flaps.db-wal`. Use the SQLite backup API instead, either from
the host:

```bash
mkdir -p backups
sqlite3 data/flaps.db ".backup backups/flaps-$(date +%F).db"
```

or, without `sqlite3` on the host, from the container (Node's built-in `node:sqlite`):

```bash
docker compose exec flaps node -e "const { DatabaseSync, backup } = require('node:sqlite'); (async () => { const db = new DatabaseSync('/app/data/flaps.db'); await backup(db, '/app/data/backup.db'); db.close(); })()"
docker compose cp flaps:/app/data/backup.db "backups/flaps-$(date +%F).db"
```

Daily backup from a user crontab (`crontab -e`), keeping 30 days:

```
17 3 * * * cd "$HOME/flaps" && mkdir -p backups && sqlite3 data/flaps.db ".backup backups/flaps-$(date +\%F).db" && find backups -name 'flaps-*.db' -mtime +30 -delete
```

Copy the `backups/` directory off the host regularly: a backup on the same disk is not a backup.

## 6. Update

```bash
cd ~/flaps
git pull
docker tag "$(docker compose config --images)" flaps:previous   # keep the running image for rollback
docker compose build
docker compose up -d
curl -f https://flaps.example.com/healthz && docker compose ps
```

`docker compose ps` reports `healthy` about 30 seconds after the start (health check interval).

## 7. Rollback

Tag the previous image back as current and recreate the container:

```bash
cd ~/flaps
docker tag flaps:previous "$(docker compose config --images)"
docker compose up -d --no-build --force-recreate
```

If the failed update changed the database schema, also restore a backup taken before it, with the app
stopped, and keep the file owned by uid 1000:

```bash
docker compose stop flaps
mv data/flaps.db data/flaps.db.broken && rm -f data/flaps.db-wal data/flaps.db-shm
cp backups/flaps-YYYY-MM-DD.db data/flaps.db
docker compose start flaps
```

## 8. Troubleshooting

- `docker compose logs -f flaps` shows every startup error.
- `Configuration error: COOKIE_SECURE=false is only allowed with a localhost ORIGIN`: set
  `COOKIE_SECURE=true` (or remove the line) and check `ORIGIN`.
- `Configuration error: HOST must be loopback or private...`: `ALLOW_PUBLIC_BIND` was changed; the
  compose file already sets it for the container.
- `setup_required` in the logs: run the `approve-setup` command from step 4 (`npm run
  approve-setup` outside Docker, `docker compose exec flaps node dist/server/cli.js approve-setup`
  with Docker); the log line repeats both commands.
- `EACCES` or `SQLITE_CANTOPEN` at startup: `data/` is not writable by uid 1000
  (`sudo chown -R 1000:1000 data`).
- The browser refuses the passkey: the page must be served at exactly `ORIGIN` over HTTPS (or
  `http://localhost`), and `RP_ID` must be its hostname or a parent domain.
- Every login returns `403 forbidden_origin`: the `Origin` header sent by the browser differs from
  `ORIGIN` (scheme, host or port).
- `502` from the proxy: the container is not on the shared network (option B) or the port is not
  published (option A); check `curl -f http://127.0.0.1:8791/healthz` from the host.

## 9. Security notes

- Never expose the app without HTTPS: the session cookie and passkeys require it, and
  `COOKIE_SECURE=false` is refused for public origins.
- Never commit `.env`: it is gitignored, and both `npm run check:privacy` and the CI secret scan
  (gitleaks) fail on personal data and credentials in tracked files.
- Keep `8791` bound to loopback or on a shared Docker network; never publish it on a public interface.
- The container runs as a non-root user with a read-only root filesystem, no capabilities and
  `no-new-privileges`: keep those settings in `docker-compose.yml`.
- Report vulnerabilities privately, see [SECURITY.md](../SECURITY.md).

## 10. Run without Docker

On a host with Node.js 24+ and npm, the built server serves the web app and the API from one
process, with the same configuration and data directory as the container. From the clone directory:

```bash
cp .env.example .env        # skip if already done
npm ci
npm run build               # dist/server + dist/web
npm start                   # node --env-file-if-exists=.env dist/server/main.js
curl -f http://127.0.0.1:8791/healthz   # {"ok":true,...}
```

`npm start` reads `.env` when present. Before enrolling the passkey, set `ORIGIN` in `.env` to the
address opened in the browser: `http://localhost:8791` for a local test, or the `https://` URL of the
reverse proxy (section 3) for a remote host; `RP_ID` defaults to its hostname and `COOKIE_SECURE`
to `true` for a non-localhost origin. Data lives in `DATA_DIR` (`./data`), backups work as in
section 5. The setup token is issued from the same directory with the same `.env`:

```bash
npm run approve-setup       # node --env-file-if-exists=.env src/server/cli.ts approve-setup
```

Nothing restarts the process after a crash or a host reboot in this mode: for a long-lived
installation, prefer Docker.
