# Security policy

## Supported version

Only the latest `main` branch, and images built from it, receives security fixes.

## Reporting a vulnerability

Please do not open a public issue. Use the private report form on this repository:
**Security** tab, then **Advisories**, then **Report a vulnerability** (GitHub Security Advisories).
Include the affected version, a description, the reproduction steps and, if possible, a proof of concept.

Flaps is maintained by a single person on a best-effort basis: allow a few days for a first answer.

## Scope

- In scope: the application code in this repository, its Docker image and its default `docker-compose.yml`.
- Out of scope: the host, reverse proxy or DNS setup of a self-hosted installation; data served by the
  third-party providers listed in `docs/PROVIDERS.md`; vulnerabilities in dependencies without a
  demonstrated impact on Flaps (report those to the dependency maintainer).

Good-faith research on your own installation is welcome. Do not access anyone else's data, do not
disrupt the service, and do not publish details before a fix is released.
