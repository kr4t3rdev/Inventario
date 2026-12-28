#!/usr/bin/env bash
# Solo datos sintéticos. El doble de AWS no toca la red.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
unset PGHOSTADDR PGSERVICE PGPORT PGOPTIONS
dir=$(mktemp -d /tmp/backup-test.XXXXXXXX)
trap 'pg_ctl -D "$dir/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$dir"' EXIT
export PATH="$dir:$PATH" PGHOST="$dir" PGUSER=postgres PGDATABASE=postgres PGPASSWORD=test
export BACKUP_BUCKET=test BACKUP_PREFIX=integration AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=us-east-1 MOCK_DIR="$dir"
unset BACKUP_ENDPOINT
cat > "$dir/aws" <<'EOF'
#!/usr/bin/env bash
set -eu
[[ $1 == --region ]] || exit 2
shift 2
[[ $1 == s3 && $2 == cp ]] || exit 2
if [[ $4 == - ]]; then
  [[ $3 == "$(cat "$MOCK_DIR/key")" ]] || exit 2
  cat "$MOCK_DIR/remote"
  if [[ ${CORRUPT:-} == yes ]]; then printf x; fi
else
  echo "$4" > "$MOCK_DIR/key"
  cp "$3" "$MOCK_DIR/remote"
fi
EOF
chmod +x "$dir/aws"
age-keygen -o "$dir/id" 2>/dev/null
AGE_RECIPIENT=$(age-keygen -y "$dir/id")
export AGE_RECIPIENT
initdb -D "$dir/db" -U postgres --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$dir/db" -o "-h '' -k $dir" -w start >/dev/null
psql -X -v ON_ERROR_STOP=1 -c 'CREATE TABLE _prisma_migrations(id int);
  CREATE TABLE tenants(id int); INSERT INTO tenants VALUES (1),(2);'
if PGDATABASE=missing bash run.sh 2>"$dir/error"; then exit 1; fi
[[ ! -f "$dir/remote" ]] || exit 1
if CORRUPT=yes bash run.sh 2>"$dir/error"; then exit 1; fi
grep -q 'stage=readback' "$dir/error" || { cat "$dir/error"; exit 1; }
result=$(bash run.sh)
[[ $result == 'backup status=readback_ok '* ]] || exit 1
pg_ctl -D "$dir/db" -m fast -w stop >/dev/null
output=$(bash verify.sh "$dir/remote" "$dir/id" "${result##*sha256=}")
grep -Fqx "backup status=restore_smoke_ok sha256=${result##*sha256=} migrations=0 tenants=2" <<< "$output"
printf x >> "$dir/remote"
if bash verify.sh "$dir/remote" "$dir/id" "${result##*sha256=}"; then exit 1; fi
echo PASS
