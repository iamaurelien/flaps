# Installing Flaps

Flaps is one Docker container (Node 24, SQLite) behind an HTTPS reverse proxy. This guide targets a
Linux host with Docker and the Compose v2 plugin; all paths are relative to the clone directory.
`flaps.example.com` is a placeholder: replace it with your own domain.

## Prerequisites

- Docker Engine with the Compose v2 plugin (`docker compose`).
- A domain pointing at the host, served over **HTTPS** by a reverse proxy already running there
  (Caddy, nginx, ...). Passkeys need a secure context: `https://` is mandatory for anything other
  than `localhost`. Flaps does not terminate TLS itself; your proxy does.
- `curl` and `git` on the host (used by `deploy/deploy.sh`). `sqlite3` is optional for backups: without it,
  `deploy/backup.sh` falls back to Node.js 24+ if present (see [Backup](#5-backup)).
- No Docker? See [Run without Docker](#10-run-without-docker); the configuration, proxy and backup
  sections still apply.

## 0. Prepare a fresh server (Debian 12+/Ubuntu 22.04+)

Skip what your host already has. As a sudo-capable, non-root user:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl git sqlite3 ufw
# Docker Engine + Compose v2 from Docker's official apt repository
sudo install -m 0755 -d /etc/apt/keyrings
. /etc/os-release
sudo curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
echo "deb [signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
sudo usermod -aG docker "$USER"   # log out and back in for the group to apply
docker compose version
```

Firewall: only SSH and HTTPS are reachable from outside; port 8791 stays on loopback.

```bash
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable
```

DNS: create an `A` (and `AAAA`) record for your domain pointing to the server before the proxy step,
or the certificate request fails. Docker publishes ports around `ufw`; that is why `docker-compose.yml`
binds `127.0.0.1` only.

## 1. Get the code

Fork the repository on GitHub, then clone your fork (a plain clone works if you only want to run it):

```bash
git clone https://github.com/<your-user>/flaps.git
cd flaps
```

## 2. Configure

```bash
cp .env.example .env
chmod 600 .env   # the file will hold secrets (VAPID private key): readable by you only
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

Pick one of the two usual layouts. On a blank server with no proxy yet, the shortest path is Caddy
(automatic Let's Encrypt certificate, needs ports 80 and 443 open and the DNS record in place):
the `caddy` package is not in the default Debian 12 or Ubuntu 22.04/24.04 repositories, so add the
official Caddy APT repository (same commands for Debian and Ubuntu):

```bash
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

The package ships a default `/etc/caddy/Caddyfile` with a `:80` site that serves a test page. Replace
its whole content with the Caddy block of option A (do not add it below the `:80` block), then
`sudo systemctl reload caddy`. On a host that already runs a proxy, add a site to it instead and
leave its other sites alone.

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

### Optional: push notifications (VAPID)

Takeoff and landing notifications need a VAPID keypair. Generate it in the running container and put the
three values in `.env`; the keys are secrets, never commit them and keep `.env` at mode `600` (`chmod 600 .env` again if you
re-created the file):

```bash
docker compose exec flaps node dist/server/cli.js generate-vapid   # prints the two keys
# add to .env: FLAPS_VAPID_PUBLIC_KEY=... FLAPS_VAPID_PRIVATE_KEY=... FLAPS_VAPID_SUBJECT=https://flaps.example.com
docker compose up -d   # recreates the container with the new environment
```

Then enable notifications in the app Settings (iPhone: install the PWA to the home screen first).

## 5. Backup

Everything lives in `data/flaps.db` (SQLite, WAL mode). Never copy a live WAL database with `cp`:
the latest pages may still sit in `flaps.db-wal`. `deploy/backup.sh` uses the SQLite backup API,
checks the snapshot with `PRAGMA integrity_check`, writes one self-contained file and rotates old ones.
With the container running, the snapshot is taken inside it (`docker compose exec`, as uid 1000 with the
container's Node 24): nothing is needed on the host, whatever your host uid. With the container stopped
it uses `sqlite3` (or Node 24+) on the host, which needs read and write access to `data/`:

```bash
deploy/backup.sh            # -> backups/flaps-YYYYMMDDTHHMMSSZ.db
deploy/backup.sh list
```

| Variable | Default | Role |
|---|---|---|
| `FLAPS_DATA_DIR` | `./data` (also read from `.env`) | Directory holding `flaps.db` |
| `BACKUP_DIR` | `./backups` | Where snapshots go |
| `BACKUP_KEEP` | `14` | Newest snapshots kept |

Relative paths in these variables are relative to the clone directory. `backups/` is created with mode
`700` and snapshots with `600`.

Daily run, option 1, a user crontab. Create the directory first: cron opens the log redirection before the
script runs, so a missing `backups/` makes every run fail silently.

```bash
mkdir -p "$HOME/flaps/backups"
crontab -e
```

```
17 3 * * * "$HOME/flaps/deploy/backup.sh" >>"$HOME/flaps/backups/backup.log" 2>&1
```

Option 2, a systemd timer (the app itself stays in Docker; this only schedules the backup). Replace
`<user>` and the clone path:

```ini
# /etc/systemd/system/flaps-backup.service
[Unit]
Description=Flaps SQLite backup

[Service]
Type=oneshot
User=<user>
ExecStart=/home/<user>/flaps/deploy/backup.sh
```

```ini
# /etc/systemd/system/flaps-backup.timer
[Unit]
Description=Daily Flaps backup

[Timer]
OnCalendar=*-*-* 03:17:00
Persistent=true

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now flaps-backup.timer
systemctl list-timers flaps-backup.timer   # next run; logs: journalctl -u flaps-backup.service
```

`deploy/deploy.sh` takes a snapshot by itself before every update. Copy `backups/` off the host
regularly (`rsync`, `rclone`...): a backup on the same disk is not a backup. Snapshots contain your
flights and the passkey; keep them private (the script creates them with mode `600`).

### Restore

```bash
sudo deploy/backup.sh restore backups/flaps-20260101T031700Z.db   # no sudo needed if your uid is 1000
```

`data/flaps.db` belongs to uid 1000 (the container user): another host user needs `sudo`. The script
checks that the restored file really gets the owner of the one it replaces and stops with an error
otherwise, before touching the current database. The FILE argument is relative to where you run the
command. It refuses a snapshot that fails the integrity check, stops the container if it is running or
restarting in a loop, stages the new file, moves the current database to
`data/flaps.db.before-restore-<timestamp>` (with its `-wal`/`-shm`; nothing is deleted), puts the snapshot
in place, starts the container and waits for `/healthz`. If anything fails before the swap, the container is
started again with the database it had. Log in to check. On a new server, install and start Flaps
(sections 0 to 4), then restore: the passkey comes with the database, no `approve-setup` is needed.

## 6. Update

```bash
cd ~/flaps
deploy/deploy.sh
```

On `main` with a clean tree, the script runs `git pull --ff-only`, takes a backup, builds, tags the
last image that deployed healthy (`<image>:last-good`) as `<image>:previous`, only when a healthy container is running
now and the build produced a different image: re-running is harmless, and a failed deploy never replaces the good
rollback image, runs `docker compose up -d` and polls `/healthz` on `127.0.0.1:$PORT` for up to
`HEALTH_TIMEOUT` seconds (default 60). It exits non-zero, prints the last container logs and names the
rollback command on any failure; a failed build leaves the running container untouched.
Options: `--no-pull` (deploy the current checkout), `--no-backup`. `deploy/deploy.sh status` shows image ids,
container state and `/healthz`.

## 7. Rollback

```bash
deploy/deploy.sh rollback
```

It re-tags `<image>:previous` as the current image, recreates the container without building, waits for
`/healthz` and prints the elapsed time. The image keeps the code of the previous version; the git checkout
stays on the newer commit until the next `deploy/deploy.sh`, which rebuilds from it. Only one level of
history is kept. The database is not touched: if the failed version changed the schema (migrations are
forward-only), also run `deploy/backup.sh restore <snapshot taken before the update>`.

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
- `deploy.sh` says `not main`: it only pulls from `main`; use `--no-pull` to deploy the current checkout.
- `deploy.sh` says `permission denied` on the Docker socket: your user is not in the `docker` group
  (or you did not log in again after `usermod`).
- `no healthy answer`: read the logs it prints (`docker compose logs flaps`); usual causes are a
  `Configuration error:` (see above) or `data/` not writable by uid 1000. Then `deploy/deploy.sh rollback`.
- `backup.sh` says `need sqlite3 or Node.js 24+`: `sudo apt-get install sqlite3`.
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
cp .env.example .env && chmod 600 .env   # skip if already done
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

## 11. Measuring install and rollback time

Acceptance targets: installation from a blank server in 15 minutes or less, rollback under 2 minutes.
Procedure, on a new VM or VPS (a throwaway cloud VM or a local Debian/Ubuntu VM both work):

1. Start with a fresh image, SSH access, and a domain already pointing at it. Note the Docker, proxy
   and Flaps versions. Open a shell and run `date +%s` (that is `T0`).
2. Follow sections 0 to 4 verbatim, including the proxy and the passkey enrollment.
3. Stop the clock when `https://<domain>/healthz` answers over HTTPS and the passkey login works:
   `date +%s` minus `T0` is the install time. Record the split between section 0 (packages), the
   build (`time docker compose build`) and the rest.
4. Make a second version available (a commit that changes something copied into the image; an empty
   commit builds the same image and leaves nothing to roll back to), run `deploy/deploy.sh`,
   then `deploy/deploy.sh rollback`. The script prints `rollback OK in <n>s`; for an outside check use
   `time deploy/deploy.sh rollback`, run three times, and keep the worst value.

| Measure | Target | Result |
|---|---|---|
| Install from blank server (steps 0 to 4) | ≤ 15 min | not measured, procedure above |
| Of which `docker compose build` | | not measured, procedure above |
| `deploy/deploy.sh rollback` on a blank server | < 2 min | not measured, procedure above |

Nothing in this table has been measured on a blank server or VPS yet; do not tick the J8 criteria until
it is filled. Automated checks, which are not a substitute:

- `npm test` (`test/deploy.test.ts`) runs the scripts against a stub Docker, a temporary directory and a
  real SQLite file: logic only, no timing.
- The CI `docker` job runs `test/deploy-docker.sh` (`npm run test:deploy:docker` where Docker is available):
  deploy, second deploy, backup from the running container, restore, rollback, on a real engine with a
  warm CI runner. It prints `rollback_seconds=<n>` and fails above 120 s. That number is a rollback
  time on a CI runner, not on your server.
