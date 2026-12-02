# ADR 0001: Core stack (Node 24, Hono, Preact, node:sqlite, SimpleWebAuthn)

- **Status:** Accepted (J0)
- **Context:** Personal self-hosted mobile-first flight tracker on a small VPS (~1 GB free RAM), $0/month budget, single Docker container, zero native addons.
- **Decision:**
  - Single npm package (`type: module`, TypeScript strict, Biome, Vitest, Vite 8).
  - Server: Node 24 + Hono + `@hono/node-server`, direct `node:sqlite` (WAL, numbered SQL migrations, no ORM).
  - Auth: Single-user passkeys via `@simplewebauthn/server` & `/browser`, CLI-gated initial setup (`approve-setup`), revocable HttpOnly cookie sessions.
  - Frontend: Preact 11 + native CSS (no React, Tailwind, Framer Motion, or icon packs).
- **Consequences:** Minimal runtime footprint (<300 MB Docker image, fast startup), zero native build steps, strict license hygiene checked in CI.
