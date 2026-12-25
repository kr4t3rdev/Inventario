#!/usr/bin/env bash
# Una ejecución por invocación. El único archivo temporal es el volcado cifrado.
set -euo pipefail
umask 077
stage=config
trap 'echo "backup status=failed stage=$stage" >&2' ERR
: "${PGHOST:?}" "${PGUSER:?}" "${PGDATABASE:?}" "${PGPASSWORD:?}"
: "${BACKUP_BUCKET:?}" "${BACKUP_PREFIX:?}" "${AGE_RECIPIENT:?}"
: "${AWS_ACCESS_KEY_ID:?}" "${AWS_SECRET_ACCESS_KEY:?}" "${AWS_DEFAULT_REGION:?}"
[[ $BACKUP_BUCKET =~ ^[a-z0-9][a-z0-9.-]+$ ]] || exit 2
[[ $BACKUP_PREFIX =~ ^[a-zA-Z0-9_-]+$ ]] || exit 2
[[ $AGE_RECIPIENT =~ ^age1[a-z0-9]+$ ]] || exit 2
args=(--region "$AWS_DEFAULT_REGION")
if [[ -n ${BACKUP_ENDPOINT:-} ]]; then
  [[ $BACKUP_ENDPOINT == https://* ]] || exit 2
  args+=(--endpoint-url "$BACKUP_ENDPOINT")
fi
export AWS_PAGER="" AWS_RETRY_MODE=standard AWS_MAX_ATTEMPTS=4
export PGCONNECT_TIMEOUT=10 PGSSLMODE="${PGSSLMODE:-require}"
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
trap 'exit 143' TERM
nonce=$(openssl rand -hex 12)
object="$BACKUP_PREFIX/$(date -u +%Y%m%dT%H%M%SZ)-$nonce.dump.age"
uri="s3://$BACKUP_BUCKET/$object"
stage=dump-encrypt
pg_dump --no-password --format=custom --lock-wait-timeout=30s |
  age -r "$AGE_RECIPIENT" -o "$dir/archive"
stage=hash
digest=$(shasum -a 256 "$dir/archive" | awk '{print $1}')
bytes=$(wc -c < "$dir/archive" | tr -d ' ')
stage=upload
aws "${args[@]}" s3 cp "$dir/archive" "$uri" --only-show-errors
stage=readback
actual=$(aws "${args[@]}" s3 cp "$uri" - --only-show-errors | shasum -a 256 | awk '{print $1}')
[ "$actual" = "$digest" ]
printf 'backup status=readback_ok key=%s bytes=%s sha256=%s\n' "$object" "$bytes" "$digest"
