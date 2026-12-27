import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import type { AuthenticatedUser } from '@/lib/auth-middleware';
import { POST as login } from '@/app/api/mobile/v1/auth/login/route';
import { GET as me } from '@/app/api/mobile/v1/auth/me/route';
import { withTestTenant } from '@/lib/db/tenant-context';
import { POST } from '@/app/api/mobile/v1/sales/sync/route';

/**
 * @description Prueba aislada de transporte, persistencia iOS y transacción TCP.
 * @param {AuthenticatedUser} user - Identidad sintética del tenant desechable.
 * @param {string} point - Punto de venta con turno abierto.
 * @param {string} product - Producto de la prueba con precio 15.
 * @param {string} customer - Cliente exclusivo de esta ejecución.
 * @param {string} testPassword - Contraseña efímera del usuario de prueba.
 * @returns {Promise<string>} ID confirmado antes de cortar la conexión.
 */
export async function runSaleBridge(
  user: AuthenticatedUser, point: string, product: string, customer: string,
  testPassword: string,
): Promise<string> {
  const cwd = process.env.FMD_IOS_DIR;
  const simulator = process.env.FMD_IOS_SIMULATOR;
  if (!cwd || !simulator || !user.tenantId) throw new Error('Falta configurar el simulador iOS.');
  const tenantId = user.tenantId;
  const origin = 'http://127.0.0.1:18764';
  let phase = 1;
  let saleID = '';
  const keys: string[] = [];
  const bodies: unknown[] = [];
  const failures: string[] = [];
  let logins = 0;
  let validations = 0;
  const server = createServer(async (req, res) => {
    try {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      const profile = { tenantId, userId: user.userId, email: user.email };
      if (req.url === '/fixture' && req.method === 'GET') {
        res.end(JSON.stringify({ ...profile, phase, point, product, customer, saleID }));
        return;
      }
      if (req.url === '/api/mobile/v1/auth/login' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 1024) throw new Error('Login de prueba demasiado grande.');
        }
        if (JSON.parse(body).email !== user.email) {
          res.writeHead(400).end();
          return;
        }
        const response = await login(new Request(origin + req.url, {
          method: 'POST', body, headers: { 'Content-Type': 'application/json' },
        }));
        if (!response.ok) throw new Error(`Login móvil: HTTP ${response.status}`);
        logins++;
        res.end(await response.text());
        return;
      }
      const authorization = req.headers.authorization;
      if (!authorization) {
        res.writeHead(401).end();
        return;
      }
      if (req.url === '/api/mobile/v1/auth/me' && req.method === 'GET') {
        const response = await me(new Request(origin + req.url, { headers: { authorization } }));
        if (!response.ok) throw new Error(`Validación móvil: HTTP ${response.status}`);
        const current = await response.json();
        expect(current.userId).toBe(user.userId);
        expect(current.tenantId).toBe(tenantId);
        validations++;
        res.end(JSON.stringify(current));
        return;
      }
      const key = req.headers['idempotency-key'];
      if (req.url !== '/api/mobile/v1/sales/sync' || req.method !== 'POST'
        || typeof key !== 'string') {
        res.writeHead(400).end();
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) throw new Error('Solicitud de prueba demasiado grande.');
      }
      const input = JSON.parse(body);
      expect(input).toMatchObject({
        clienteId: customer, puntoDeVentaId: point, metodoPago: 'CREDITO',
        items: [{ productoId: product, precioUnitario: 15, cantidad: 1 }],
      });
      keys.push(key);
      bodies.push(input);
      const request = new Request(origin + req.url, {
        method: 'POST', body,
        headers: { authorization, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
      });
      const response = await withTestTenant(tenantId, () => POST(request));
      const text = await response.text();
      if (!response.ok) throw new Error(`TCP ${response.status}: ${text.slice(0, 300)}`);
      const { ventaId } = JSON.parse(text);
      expect(ventaId).toBeTruthy();
      if (phase === 1) {
        saleID = ventaId;
        res.destroy();
        return;
      }
      expect(ventaId).toBe(saleID);
      res.end(text);
    } catch (error) {
      failures.push(String(error));
      res.writeHead(500).end();
    }
  });
  try {
    server.listen(18764, '127.0.0.1');
    await once(server, 'listening');
    for (phase = 1; phase <= 2; phase++) {
      await promisify(execFile)('xcodebuild', [
        'test-without-building', '-scheme', 'FinanceMDM',
        '-destination', `platform=iOS Simulator,id=${simulator}`,
        '-only-testing:FinanceMDMTests/SaleSyncBridgeTests/testRecovery',
        '-parallel-testing-enabled', 'NO', '-quiet',
      ], {
        cwd, timeout: 265_000,
        env: {
          NODE_ENV: 'test',
          PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
          TEST_RUNNER_FMD_BRIDGE_PASSWORD: testPassword,
        },
      }).catch((error) => {
        throw new Error(`XCTest fase ${phase}: ${failures.join('; ')} ${error.message}`);
      });
      expect(failures).toEqual([]);
      expect(logins).toBe(phase);
      expect(validations).toBe(phase);
      expect(keys).toHaveLength(phase);
      expect(saleID).toBeTruthy();
    }
    expect(keys[1]).toBe(keys[0]);
    expect(bodies[1]).toEqual(bodies[0]);
    return saleID;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
