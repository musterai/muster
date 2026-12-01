# Caddy with the Porkbun DNS module, so it can obtain certificates with the
# ACME DNS-01 challenge. That works for hosts that are reachable only on a
# private network: Let's Encrypt never has to connect to them.
ARG CADDY_VERSION=2.11.4
FROM docker.io/library/caddy:${CADDY_VERSION}-builder AS builder
RUN xcaddy build --with github.com/caddy-dns/porkbun

FROM docker.io/library/caddy:${CADDY_VERSION}-alpine
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
