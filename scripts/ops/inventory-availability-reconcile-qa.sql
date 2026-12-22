-- QA only. Default dry-run; explicit apply requires exact count/fingerprint.
-- Recalculates only derived availability from stored nonnegative physical/reservations.
-- It never changes physical, reserves, locations, documents or Kardex.
\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply false
\endif
BEGIN ISOLATION LEVEL SERIALIZABLE;
SET LOCAL statement_timeout = '20s';
SET LOCAL lock_timeout = '2s';
SELECT set_config('inventory_reconcile.tenant', :'tenant_id', true) AS scoped_tenant \gset
DO $$
BEGIN
  IF current_database() !~ '^tcp_test_[a-z0-9_]+$'
    OR inet_server_addr() IS NULL OR NOT (inet_server_addr() <<= inet '127.0.0.0/8' OR inet_server_addr() = inet '::1') THEN
    RAISE EXCEPTION 'Solo se permite una base QA local tcp_test_*';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE "tenantId" = current_setting('inventory_reconcile.tenant')) THEN
    RAISE EXCEPTION 'Tenant no encontrado';
  END IF;
END $$;

CREATE TEMP TABLE qa_disponible_plan ON COMMIT DROP AS
SELECT s."tenantId", s."productoId", s."tipoUbicacion", s."ubicacionId",
  s.cantidad, s."cantidadReservada", s."cantidadDisponible" AS anterior,
  s.cantidad - s."cantidadReservada" AS esperado
FROM public."StockUbicacion" s JOIN public."Producto" p
  ON p.id = s."productoId" AND p."tenantId" = s."tenantId"
WHERE s."tenantId" = current_setting('inventory_reconcile.tenant')
  AND s.cantidad >= 0 AND s."cantidadReservada" BETWEEN 0 AND s.cantidad
  AND s."cantidadDisponible" IS DISTINCT FROM s.cantidad - s."cantidadReservada";

SELECT count(*) AS candidates,
  md5(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p."productoId",p."tipoUbicacion",p."ubicacionId")::text,'[]')) AS fingerprint
FROM qa_disponible_plan p \gset
SELECT count(*) AS invalid FROM public."StockUbicacion" s
WHERE s."tenantId" = current_setting('inventory_reconcile.tenant')
  AND (s.cantidad < 0 OR s."cantidadReservada" NOT BETWEEN 0 AND s.cantidad
    OR NOT EXISTS (SELECT 1 FROM public."Producto" p WHERE p.id=s."productoId" AND p."tenantId"=s."tenantId")) \gset

\if :apply
  SELECT set_config('inventory_reconcile.count', :'expected_count', true) AS expected_count_config,
    set_config('inventory_reconcile.hash', :'expected_fingerprint', true) AS expected_hash_config \gset
  DO $$
  DECLARE n bigint; h text;
  BEGIN
    SELECT count(*), md5(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p."productoId",p."tipoUbicacion",p."ubicacionId")::text,'[]'))
    INTO n,h FROM qa_disponible_plan p;
    IF n <> current_setting('inventory_reconcile.count')::bigint
      OR h <> current_setting('inventory_reconcile.hash') THEN
      RAISE EXCEPTION 'El plan cambió; vuelve a generar dry-run';
    END IF;
  END $$;
  WITH corrected AS (
    UPDATE public."StockUbicacion" s SET "cantidadDisponible" = p.esperado
    FROM qa_disponible_plan p WHERE s."tenantId" = p."tenantId" AND s."productoId" = p."productoId"
      AND s."tipoUbicacion" = p."tipoUbicacion" AND s."ubicacionId" = p."ubicacionId"
      AND s.cantidad = p.cantidad AND s."cantidadReservada" = p."cantidadReservada"
      AND s."cantidadDisponible" IS NOT DISTINCT FROM p.anterior
    RETURNING 1
  ) SELECT count(*) AS applied FROM corrected \gset
  SELECT set_config('inventory_reconcile.applied', :'applied', true) AS applied_config \gset
  DO $$ BEGIN
    IF current_setting('inventory_reconcile.applied')::bigint <> current_setting('inventory_reconcile.count')::bigint
    THEN RAISE EXCEPTION 'Cambio concurrente o duplicado; rollback'; END IF;
  END $$;
  COMMIT;
\else
  \set applied 0
  ROLLBACK;
\endif
SELECT json_build_object('candidates', :candidates, 'invalid', :invalid,
  'fingerprint', :'fingerprint', 'applied', :applied);
