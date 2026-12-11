-- Política de canje de cupones por punto de venta (D3).
-- "ESTRICTA" rechaza la venta cuando el cupón enviado es inválido;
-- null o cualquier otro valor conserva el comportamiento tolerante previo.
ALTER TABLE "PuntoDeVenta" ADD COLUMN "cuponPolitica" TEXT;
