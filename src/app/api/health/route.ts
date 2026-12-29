import { NextResponse } from 'next/server';

/**
 * @description Endpoint de liveness para Docker y monitoreo; no verifica dependencias
 * @returns {NextResponse} Estado de salud de la aplicación
 */
export async function GET(): Promise<NextResponse> {
  try {
    // Verificar que la app está respondiendo
    const healthStatus = {
      status: 'healthy',
      check: 'liveness',
      readiness: 'not_checked',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      environment: process.env.NODE_ENV || 'unknown',
      deploymentEnvironment:
        process.env.DEPLOYMENT_ENVIRONMENT || process.env.NODE_ENV || 'unknown',
      deploymentSha: process.env.RAILWAY_GIT_COMMIT_SHA || 'unknown',
      version: process.env.npm_package_version || '1.0.0',
    };

    return NextResponse.json(healthStatus, {
      status: 200, headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return NextResponse.json(
      {
        status: 'unhealthy',
        check: 'liveness',
        readiness: 'not_checked',
        timestamp: new Date().toISOString(),
        error: 'Health check failed',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
