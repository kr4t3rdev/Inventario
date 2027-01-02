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
      - 'src/features/backups/storage/age-sealer.ts'
      - 'src/features/backups/storage/private-backup-writer.ts'
      - 'src/features/backups/storage/private-backup-reader.ts'
      - 'src/features/backups/storage/pg-dump-global.ts'
      - 'Dockerfile'
      - 'src/features/backups/backup-engine.ts'
      - 'src/app/api/cron/backups/route.ts'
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
grep -Fxq '          docker run --rm --network none --memory 512m --cpus 1 -i -e BACKUP_APP_QA_REQUIRED=yes' "$workflow" || fail 'isolated run changed'
grep -Fxq '          env -i PATH=/usr/bin:/bin "$(node -p process.execPath)" --experimental-strip-types infra/postgres-backup/qa/emit-app-global-fixture.mjs |' "$workflow" || fail 'fixed app fixture missing'
grep -A1 -Fx '      - name: Synthetic backup and restore without network' "$workflow" | grep -Fxq '        shell: bash' || fail 'pipefail shell missing'
grep -Fxq '          --entrypoint bash fin-mdm-backup-qa /opt/backup/test.sh' "$workflow" || fail 'synthetic entrypoint changed'
[[ $(grep -Fxc '      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4' "$workflow") == 1 ]] || fail 'pinned Node runtime missing'
grep -Fxq "          node-version: '22'" "$workflow" || fail 'Node version changed'
grep -Fxq '      - name: Synthetic retention preview (dry-run only)' "$workflow" || fail 'retention QA step missing'
[[ $(grep -Fxc '        run: node --test infra/postgres-backup/qa/test-retention-preview.mjs' "$workflow") == 1 ]] || fail 'retention tests missing or repeated'
grep -Fxq '      - name: Synthetic global correspondence (memory only)' "$workflow" || fail 'global correspondence QA step missing'
[[ $(grep -Fxc '        run: node --test infra/postgres-backup/qa/test-global-correspondence.mjs' "$workflow") == 1 ]] || fail 'global correspondence tests missing or repeated'
grep -Fxq '      - name: Install official age CLI for synthetic app provider' "$workflow" || fail 'age install step missing'
[[ $(grep -Fxc '          sudo apt-get install -y --no-install-recommends age' "$workflow") == 1 ]] || fail 'official age package missing or repeated'
[[ $(grep -Fxc '        run: env -i PATH=/usr/bin:/bin "$(node -p process.execPath)" --experimental-strip-types --test infra/postgres-backup/qa/test-age-sealer.node.mjs' "$workflow") == 1 ]] || fail 'real age roundtrip missing or repeated'
if grep -Eq 'continue-on-error:|--test-name-pattern|--test-skip-pattern' "$workflow"; then fail 'age QA must not be skipped'; fi
printf 'PASS: reusable backup workflow contract\n'
