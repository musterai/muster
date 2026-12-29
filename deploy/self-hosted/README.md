# Self-hosted Muster with Keycloak

One Docker host runs a complete team setup:

```
browser / muster connect ──HTTPS──> Caddy ──> Muster (enforced mode)
                                        └──> Keycloak ──> Postgres
```

- **Muster** in enforced mode: every request needs a login; workspaces, roles
  and invitations apply.
- **Keycloak** is the OIDC provider, in realm `muster` with a confidential
  client `muster`.
- **Caddy** is the only service with host ports. It gets real Let's Encrypt
  certificates with the DNS-01 challenge (Porkbun here), so both hostnames may
  point at a private LAN address and nothing needs to be reachable from the
  Internet. For another DNS provider, swap the module in `Caddy.Dockerfile`
  and the `acme_dns` block in `Caddyfile`.

## Setup

1. **DNS.** Create A records for both hostnames pointing at the host's LAN
   address. At Porkbun, also create an API key pair and enable *API Access*
   for the domain.

2. **Images.** Build for the host's architecture, for example on another
   machine with Podman, then copy them over:

   ```sh
   podman build --platform linux/amd64 -t localhost/muster:latest .
   podman build --platform linux/amd64 -t localhost/muster-caddy:latest -f deploy/self-hosted/Caddy.Dockerfile deploy/self-hosted
   podman save localhost/muster:latest localhost/muster-caddy:latest | ssh host docker load
   ```

3. **Configuration.** On the host, put `compose.yml`, `Caddyfile`,
   `init-secrets.sh` and `.env.example` in one directory, copy `.env.example`
   to `.env` and fill it in (leave `MUSTER_BOOTSTRAP_OWNER_SUBJECT` empty for
   now), then run `./init-secrets.sh`. It creates `secrets/` with random
   passwords, the OIDC client secret and the Keycloak realm, and prints no
   values. Fill in `secrets/dns.env` with the API key pair.

4. **Keycloak and Caddy.** `docker compose up -d keycloak caddy`. Caddy logs
   show the certificates arriving. The Keycloak admin console is at
   `https://SSO_HOST/admin/`; the one-time admin password is in
   `secrets/keycloak.env`. Create a permanent admin and remove the bootstrap
   one.

5. **Your user.** In realm `muster`, create your user with a verified email
   and set its password. Copy its *ID* into `MUSTER_BOOTSTRAP_OWNER_SUBJECT`
   in `.env`.

6. **Existing data (optional).** To bring an existing SQLite database, copy a
   consistent snapshot (`sqlite3 muster.db ".backup snapshot.db"`) into the
   `muster-data` volume as `muster.db` before the first start. Its projects
   stay in their workspace; your first login makes you its owner.

7. **Muster.** `docker compose up -d`. Sign in at `https://MUSTER_HOST`, then
   invite the rest of the team from the admin panel.

## Agents

```sh
muster login --server https://MUSTER_HOST
muster connect --server https://MUSTER_HOST
```

`connect` prints the local `mcp.json` entry for clients that cannot send an
`Authorization` header. Clients with MCP OAuth support can use
`https://MUSTER_HOST/mcp` directly.

## Backups

Muster's data is the SQLite file and the uploaded images in the `muster-data`
volume; see
[docs/deployment.md](../../docs/deployment.md#backing-up-and-restoring-the-sqlite-database).
Keycloak's users live in the `keycloak-db` volume; back it up with
`docker compose exec keycloak-db pg_dump -U keycloak keycloak`.
