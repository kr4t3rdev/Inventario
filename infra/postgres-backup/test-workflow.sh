#!/usr/bin/env bash
# Contrato estático de regresión: no ejecuta Docker ni contacta servicios.
set -euo pipefail
cd "$(dirname "$0")/../.."
workflow=.github/workflows/backup-qa.yml
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
# El ensayo debe funcionar para cualquier PR propio, no solo este borrador.
guard='    if: github.event.pull_request.head.repo.full_name == github.repository'
grep -Fxq "$guard" "$workflow" || fail 'guard must allow all same-repository PRs'
[[ $(grep -Ec '^[[:space:]]*if:' "$workflow") == 1 ]] || fail 'unexpected job guard'
expected_trigger=$(cat <<'YAML'
on:
  pull_request:
    branches: [main]
    types: [opened, synchronize, reopened]
    paths:
      - 'infra/postgres-backup/**'
      - '.github/workflows/backup-qa.yml'
YAML
)
actual_trigger=$(awk '/^on:/{p=1} /^permissions:/{p=0} p && NF' "$workflow")
[[ $actual_trigger == "$expected_trigger" ]] || fail 'trigger scope changed'
expected_permissions=$'permissions:\n  contents: read'
actual_permissions=$(awk '/^permissions:/{p=1} /^jobs:/{p=0} p && NF' "$workflow")
[[ $actual_permissions == "$expected_permissions" ]] || fail 'permissions changed'
[[ $(grep -Ec '^[[:space:]]*permissions:' "$workflow") == 1 ]] || fail 'job permissions override'
if grep -Eq 'secrets\.|^[[:space:]]*environment:|--volume|--mount|[[:space:]]-v[[:space:]]' "$workflow"; then
  fail 'external credentials, environment or host mount introduced'
fi
grep -Fxq '          ref: ${{ github.event.pull_request.head.sha }}' "$workflow" || fail 'checkout head changed'
grep -Fxq '          persist-credentials: false' "$workflow" || fail 'checkout credentials persisted'
grep -Fxq '          docker run --rm --network none --memory 512m --cpus 1' "$workflow" || fail 'isolated run changed'
grep -Fxq '          --entrypoint bash fin-mdm-backup-qa /opt/backup/test.sh' "$workflow" || fail 'synthetic entrypoint changed'
printf 'PASS: reusable backup workflow contract\n'
