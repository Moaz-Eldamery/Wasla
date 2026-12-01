#!/bin/sh
set -eu
database=$(cat /ha-state/database-target)
server=$(cat /ha-state/server-target)
case "$database" in postgres|postgres-standby) ;; *) echo 'Invalid database target' >&2; exit 1 ;; esac
case "$server" in primary) auth=auth; core=core ;; standby) auth=auth-standby; core=core-standby ;; *) echo 'Invalid server target' >&2; exit 1 ;; esac
origins=${CORS_ORIGINS:-http://localhost:8081,http://localhost:8082}
# These characters cannot occur in a CORS origin and could alter generated YAML.
cr=$(printf '\r')
case "$origins" in *\"*|*\\*|*"$cr"*|*'
'*) echo 'Invalid CORS origins' >&2; exit 1 ;; esac
origins=$(printf '%s' "$origins" | sed 's/,/","/g')
cat > /tmp/ha-routing.yml <<EOF
http:
  routers:
    auth:
      rule: 'Path(\`/auth\`) || PathPrefix(\`/auth/\`)'
      entryPoints: [web]
      service: auth
      middlewares: [cors, strip-identity, rate-limit, body-limit]
    core:
      rule: 'PathPrefix(\`/\`)'
      priority: 1
      entryPoints: [web]
      service: core
      middlewares: [cors, strip-identity, rate-limit, body-limit, auth-check]
    options:
      rule: 'Method(\`OPTIONS\`) && PathPrefix(\`/\`)'
      priority: 110
      entryPoints: [web]
      service: core
      middlewares: [cors, strip-identity, rate-limit, body-limit]
  services:
    auth:
      loadBalancer:
        servers: [{url: 'http://$auth:3000'}]
        healthCheck: {path: /auth/health, interval: 5s, timeout: 2s}
    core:
      loadBalancer:
        servers: [{url: 'http://$core:3000'}]
        healthCheck: {path: /health, interval: 5s, timeout: 2s}
  middlewares:
    cors:
      headers:
        accessControlAllowOriginList: ["$origins"]
        accessControlAllowMethods: [GET, POST, PUT, PATCH, DELETE, OPTIONS]
        accessControlAllowHeaders: [Authorization, Content-Type]
        accessControlMaxAge: 600
        addVaryHeader: true
    strip-identity:
      headers:
        customRequestHeaders: {X-User-Id: '', X-User-Type: '', X-User-Roles: ''}
    rate-limit:
      rateLimit: {average: 20, burst: 50}
    body-limit:
      buffering: {maxRequestBodyBytes: 11534336}
    auth-check:
      forwardAuth:
        address: http://$auth:3000/auth/check
        authResponseHeaders: [X-User-Id, X-User-Type, X-User-Roles]
tcp:
  routers:
    database:
      rule: 'HostSNI(\`*\`)'
      entryPoints: [database]
      service: database
  services:
    database:
      loadBalancer:
        servers: [{address: '$database:5432'}]
EOF
exec traefik --providers.file.filename=/tmp/ha-routing.yml --providers.file.watch=false \
  --entrypoints.web.address=:80 --entrypoints.database.address=:5432 --ping=true --accesslog=true
