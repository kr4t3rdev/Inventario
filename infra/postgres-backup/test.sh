#!/usr/bin/env bash
# Solo datos sintéticos. El doble de AWS no toca la red.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
unset PGHOSTADDR PGSERVICE PGPORT PGOPTIONS
dir=$(mktemp -d /tmp/backup-test.XXXXXXXX)
trap 'pg_ctl -D "$dir/restore-db" -m immediate stop >/dev/null 2>&1 || true; pg_ctl -D "$dir/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$dir"' EXIT
export PATH="$dir:$PATH" PGHOST="$dir" PGUSER=postgres PGDATABASE=postgres PGPASSWORD=test
export BACKUP_BUCKET=test BACKUP_PREFIX=integration AWS_ACCESS_KEY_ID=test
export AWS_SECRET_ACCESS_KEY=test AWS_DEFAULT_REGION=us-east-1 MOCK_DIR="$dir"
unset BACKUP_ENDPOINT
if [[ ${BACKUP_APP_QA_REQUIRED:-no} == yes ]]; then
  head -c 8193 > "$dir/app-archive.gz"
  [[ $(wc -c < "$dir/app-archive.gz") -lt 8193 ]]
fi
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
# Fixed 21-row relational QA fixture: not the application schema.
psql -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE _prisma_migrations(id int);
CREATE TABLE native_precision (tenant text, ordinal integer, at timestamp(6), tags text[], details jsonb, raw bytea,
  PRIMARY KEY (tenant, ordinal));
INSERT INTO native_precision VALUES
  ('T-A',1,'2026-01-02 03:04:05.123456',ARRAY['comma,value','back' || chr(92) || 'slash'],
    jsonb_build_object('literal','back' || chr(92) || 'slash'),decode('00ff','hex')),
  ('T-A',2,'2026-01-02 03:04:05.654321',ARRAY[NULL,''],NULL,decode('ab','hex'));
CREATE TABLE tenants(id text PRIMARY KEY);
CREATE TABLE companies(id text PRIMARY KEY, tenant text NOT NULL REFERENCES tenants);
CREATE TABLE products(id text PRIMARY KEY, company text NOT NULL REFERENCES companies);
CREATE TABLE stock(id text PRIMARY KEY, product text NOT NULL REFERENCES products, units int NOT NULL);
CREATE TABLE sales(id text PRIMARY KEY, company text NOT NULL REFERENCES companies, currency text NOT NULL, cents int NOT NULL);
CREATE TABLE sale_lines(id text PRIMARY KEY, sale text NOT NULL REFERENCES sales, product text NOT NULL REFERENCES products, units int NOT NULL, unit_cents int NOT NULL);
CREATE TABLE journals(id text PRIMARY KEY, sale text NOT NULL REFERENCES sales, company text NOT NULL REFERENCES companies);
CREATE TABLE journal_lines(id text PRIMARY KEY, journal text NOT NULL REFERENCES journals, debit int NOT NULL, credit int NOT NULL);
INSERT INTO tenants VALUES ('T-A'),('T-B');
INSERT INTO companies VALUES ('E-A1','T-A'),('E-A2','T-A'),('E-B1','T-B');
INSERT INTO products VALUES ('P-A1','E-A1'),('P-A2','E-A2'),('P-B1','E-B1');
INSERT INTO stock VALUES ('S-A1','P-A1',7),('S-A2','P-A2',4),('S-B1','P-B1',9);
INSERT INTO sales VALUES ('V-A1','E-A1','USD',2500),('V-B1','E-B1','USD',3300);
INSERT INTO sale_lines VALUES ('L-A1','V-A1','P-A1',2,1250),('L-B1','V-B1','P-B1',1,3300);
INSERT INTO journals VALUES ('J-A1','V-A1','E-A1'),('J-B1','V-B1','E-B1');
INSERT INTO journal_lines VALUES ('JL-A1-D','J-A1',2500,0),('JL-A1-C','J-A1',0,2500),('JL-B1-D','J-B1',3300,0),('JL-B1-C','J-B1',0,3300);
SQL
if PGDATABASE=missing bash run.sh 2>"$dir/error"; then exit 1; fi
[[ ! -f "$dir/remote" ]] || exit 1
if CORRUPT=yes bash run.sh 2>"$dir/error"; then exit 1; fi
grep -q 'stage=readback' "$dir/error" || { cat "$dir/error"; exit 1; }
result=$(bash run.sh)
[[ $result == 'backup status=readback_ok '* ]] || exit 1
pg_ctl -D "$dir/db" -m fast -w stop >/dev/null
output=$(bash verify.sh "$dir/remote" "$dir/id" "${result##*sha256=}")
grep -Fqx "backup status=restore_smoke_ok sha256=${result##*sha256=} migrations=0 tenants=2" <<< "$output"
# Separate fixed restore target inside this synthetic QA directory only.
# The operational verifier remains unchanged and its smoke is still run above.
[[ "$(shasum -a 256 "$dir/remote" | awk '{print $1}')" = "${result##*sha256=}" ]]
initdb -D "$dir/restore-db" -U postgres --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$dir/restore-db" -o "-h '' -k $dir" -w start >/dev/null
age -d -i "$dir/id" "$dir/remote" |
  pg_restore -h "$dir" -U postgres -d postgres --exit-on-error --no-owner --no-privileges
# Independent literal oracles on recovered data, never printing rows.
equal=$(psql -X -A -t -h "$dir" -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
WITH actual AS (
  SELECT jsonb_build_object(
    'tenants',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id COLLATE "C") FROM tenants t),
    'companies',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id COLLATE "C") FROM companies t),
    'products',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id COLLATE "C") FROM products t),
    'stock',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id COLLATE "C") FROM stock t),
    'sales',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id COLLATE "C") FROM sales t),
    'sale_lines',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id COLLATE "C") FROM sale_lines t),
    'journals',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id COLLATE "C") FROM journals t),
    'journal_lines',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id COLLATE "C") FROM journal_lines t)
  ) AS rows
)
SELECT rows = '{
  "tenants":[{"id":"T-A"},{"id":"T-B"}],
  "companies":[{"id":"E-A1","tenant":"T-A"},{"id":"E-A2","tenant":"T-A"},{"id":"E-B1","tenant":"T-B"}],
  "products":[{"id":"P-A1","company":"E-A1"},{"id":"P-A2","company":"E-A2"},{"id":"P-B1","company":"E-B1"}],
  "stock":[{"id":"S-A1","product":"P-A1","units":7},{"id":"S-A2","product":"P-A2","units":4},{"id":"S-B1","product":"P-B1","units":9}],
  "sales":[{"id":"V-A1","company":"E-A1","currency":"USD","cents":2500},{"id":"V-B1","company":"E-B1","currency":"USD","cents":3300}],
  "sale_lines":[{"id":"L-A1","sale":"V-A1","product":"P-A1","units":2,"unit_cents":1250},{"id":"L-B1","sale":"V-B1","product":"P-B1","units":1,"unit_cents":3300}],
  "journals":[{"id":"J-A1","sale":"V-A1","company":"E-A1"},{"id":"J-B1","sale":"V-B1","company":"E-B1"}],
  "journal_lines":[{"id":"JL-A1-C","journal":"J-A1","debit":0,"credit":2500},{"id":"JL-A1-D","journal":"J-A1","debit":2500,"credit":0},
                   {"id":"JL-B1-C","journal":"J-B1","debit":0,"credit":3300},{"id":"JL-B1-D","journal":"J-B1","debit":3300,"credit":0}]
}'::jsonb
AND (SELECT count(*) = 0 FROM _prisma_migrations)
AND (SELECT array_agg(tablename::text ORDER BY tablename::text COLLATE "C") FROM pg_tables WHERE schemaname='public') =
    ARRAY['_prisma_migrations','companies','journal_lines','journals','native_precision','products','sale_lines','sales','stock','tenants']::text[]
AND (SELECT jsonb_object_agg(table_name, types) FROM (
       SELECT table_name, jsonb_object_agg(column_name, data_type) AS types
       FROM information_schema.columns WHERE table_schema='public' GROUP BY table_name
     ) AS columns_by_table) = '{
    "_prisma_migrations":{"id":"integer"},
    "tenants":{"id":"text"},
    "companies":{"id":"text","tenant":"text"},
    "products":{"id":"text","company":"text"},
    "stock":{"id":"text","product":"text","units":"integer"},
    "sales":{"id":"text","company":"text","currency":"text","cents":"integer"},
    "sale_lines":{"id":"text","sale":"text","product":"text","units":"integer","unit_cents":"integer"},
    "journals":{"id":"text","sale":"text","company":"text"},
    "native_precision":{"tenant":"text","ordinal":"integer","at":"timestamp without time zone","tags":"ARRAY","details":"jsonb","raw":"bytea"},
    "journal_lines":{"id":"text","journal":"text","debit":"integer","credit":"integer"}
  }'::jsonb
AND (SELECT count(*) = 9 FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype='p')
AND (SELECT count(*) = 9 FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype='f' AND convalidated)
FROM actual;
SQL
)
[[ "$equal" = t ]] || { echo 'global QA correspondence not certified' >&2; exit 1; }
precision=$(psql -X -A -t -h "$dir" -U postgres -d postgres -v ON_ERROR_STOP=1 <<'SQL'
SELECT count(*)=2 AND bool_and(tenant='T-A' AND
  CASE ordinal WHEN 1 THEN at='2026-01-02 03:04:05.123456'::timestamp
    AND tags=ARRAY['comma,value','back' || chr(92) || 'slash']
    AND details=jsonb_build_object('literal','back' || chr(92) || 'slash') AND raw=decode('00ff','hex')
  WHEN 2 THEN at='2026-01-02 03:04:05.654321'::timestamp
    AND tags IS NOT DISTINCT FROM ARRAY[NULL,''] AND details IS NULL AND raw=decode('ab','hex')
  ELSE false END) FROM native_precision;
SQL
)
[[ "$precision" = t ]] || { echo 'native precision not certified' >&2; exit 1; }
echo 'backup status=native_precision_ok rows=2'
# Independent app-format evidence: fixed fabricated SQLBuilder fixture only.
# The CI pipe is bounded and compared byte-for-byte before any SQL is executed.
if [[ ${BACKUP_APP_QA_REQUIRED:-no} == yes ]]; then
  gzip -dc "$dir/app-archive.gz" | head -c 8193 > "$dir/app-archive.sql"
  [[ $(wc -c < "$dir/app-archive.sql") -lt 8193 ]]
  cat > "$dir/expected-app.sql" <<'SQL'
-- ============================================================
-- TCP Database Backup
-- Type: full
-- Generated at: 2026-01-01T00:00:00.000Z
-- Tables: 1
-- ============================================================

SET session_replication_role = replica;
CREATE TABLE IF NOT EXISTS "qa_app_format" (
  "id" integer NOT NULL,
  "label" text,
  PRIMARY KEY ("id")
);
CREATE INDEX qa_app_label_idx ON qa_app_format (label);
INSERT INTO "qa_app_format" ("id","label") VALUES
(1,'O''Brien'),
(2,'Café'),
(3,NULL)
ON CONFLICT DO NOTHING;
SET session_replication_role = default;
-- Backup complete
SQL
  # The generated file has no trailing newline.
  truncate -s -1 "$dir/expected-app.sql"
  cmp -s "$dir/expected-app.sql" "$dir/app-archive.sql"
  createdb -h "$dir" -U postgres qa_app_format
  psql -X -h "$dir" -U postgres -d qa_app_format -v ON_ERROR_STOP=1 -f "$dir/app-archive.sql" >/dev/null
  app_equal=$(psql -X -A -t -h "$dir" -U postgres -d qa_app_format -v ON_ERROR_STOP=1 <<'SQL'
SELECT (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM qa_app_format t) =
  '[{"id":1,"label":"O''Brien"},{"id":2,"label":"Café"},{"id":3,"label":null}]'::jsonb
AND (SELECT count(*) = 1 FROM pg_constraint WHERE conrelid='qa_app_format'::regclass AND contype='p')
AND (SELECT count(*) = 1 FROM pg_indexes WHERE schemaname='public' AND indexname='qa_app_label_idx');
SQL
)
  [[ "$app_equal" = t ]] || { echo 'app-format synthetic correspondence not certified' >&2; exit 1; }
  echo 'backup status=app_format_qa_correspondence_ok rows=3'
fi
pg_ctl -D "$dir/restore-db" -m fast -w stop >/dev/null
echo 'backup status=global_qa_correspondence_ok rows=21'
printf x >> "$dir/remote"
if bash verify.sh "$dir/remote" "$dir/id" "${result##*sha256=}"; then exit 1; fi
echo PASS
