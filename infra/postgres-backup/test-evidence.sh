#!/usr/bin/env bash
# Prueba de contrato sin Docker, PostgreSQL, red ni claves reales.
set -euo pipefail
cd "$(dirname "$0")"
dir=$(mktemp -d /tmp/backup-evidence-test.XXXXXXXX)
trap 'rm -rf -- "$dir"' EXIT
export MOCK_DIR="$dir"
for cmd in initdb pg_ctl; do
  printf '#!/usr/bin/env bash\nexit 0\n' > "$dir/$cmd"
done
cat > "$dir/age" <<'MOCK'
#!/usr/bin/env bash
printf 'synthetic dump'
MOCK
cat > "$dir/pg_restore" <<'MOCK'
#!/usr/bin/env bash
cat >/dev/null
MOCK
cat > "$dir/psql" <<'MOCK'
#!/usr/bin/env bash
[[ ${COUNTS_FAIL:-} != yes ]] || exit 1
printf '%s\n' "${COUNTS:-3|2}"
MOCK
chmod +x "$dir/age" "$dir/pg_restore" "$dir/psql" "$dir/initdb" "$dir/pg_ctl"
export PATH="$dir:$PATH"
for cmd in initdb pg_ctl age pg_restore psql; do
  [[ $(command -v "$cmd") == "$dir/$cmd" ]] || exit 1
done
printf 'synthetic archive' > "$dir/archive"
touch "$dir/identity"
digest=$(shasum -a 256 "$dir/archive" | awk '{print $1}')
expect_ok() {
  local output
  output=$(COUNTS="$1" bash verify.sh "$dir/archive" "$dir/identity" "$digest")
  [[ $output == "backup status=restore_smoke_ok sha256=$digest migrations=$2 tenants=$3" ]]
}
expect_fail() {
  local output
  if output=$(bash verify.sh "$dir/archive" "$dir/identity" "$1" 2>&1); then
    echo 'expected failure' >&2; return 1
  fi
  [[ $output != *restore_smoke_ok* ]]
}
expect_ok '3|2' 3 2
expect_ok '0|0' 0 0
COUNTS='broken' expect_fail "$digest"
COUNTS=$'3|2\n4|2' expect_fail "$digest"
COUNTS_FAIL=yes expect_fail "$digest"
expect_fail "$(printf '%064d' 0)"
echo 'PASS: 6 evidence-contract checks'
