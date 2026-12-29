#!/usr/bin/env bash
# Restauración de ensayo: solo un clúster efímero, sin TCP ni destino configurable.
set -euo pipefail
umask 077
archive=${1:?archivo .dump.age}
identity=${2:?identidad age}
expected=${3:?SHA-256 registrado por el trabajo}
[[ $expected =~ ^[a-f0-9]{64}$ ]] || exit 2
[ "$(shasum -a 256 "$archive" | awk '{print $1}')" = "$expected" ]
unset PGHOSTADDR PGSERVICE PGPORT PGPASSWORD PGOPTIONS PGDATABASE PGUSER PGHOST
dir=$(mktemp -d /tmp/restore-check.XXXXXXXX)
trap 'pg_ctl -D "$dir/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$dir"' EXIT
initdb -D "$dir/db" -U postgres --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$dir/db" -o "-h '' -k $dir" -w start >/dev/null
age -d -i "$identity" "$archive" |
  pg_restore -h "$dir" -U postgres -d postgres --exit-on-error --no-owner --no-privileges
counts=$(psql -X -A -t -F '|' -h "$dir" -U postgres -d postgres -v ON_ERROR_STOP=1 -c \
  'SELECT (SELECT count(*) FROM public._prisma_migrations),
          (SELECT count(*) FROM public.tenants);')
pattern='^([0-9]+)\|([0-9]+)$'
[[ $counts =~ $pattern ]] || { echo 'invalid restore counts' >&2; exit 1; }
printf 'backup status=restore_smoke_ok sha256=%s migrations=%s tenants=%s\n' \
  "$expected" "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
