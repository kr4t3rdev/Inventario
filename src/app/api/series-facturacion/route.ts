import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { withAuthGet, withAuthPost } from '@/lib/auth-middleware'
import { ActionError } from '@/lib/server-actions'
import { createSeriesForTenant } from '@/features/series-facturacion/services/series-mutation-service'

interface SerieInput {
  prefijo: string
  descripcion: string
  activa?: boolean
  esPorDefecto?: boolean
}

/**
 * @description GET /api/series-facturacion - Lista las series activas del tenant.
 * @param {NextRequest} _request - Request HTTP.
 * @returns {Promise<NextResponse>} Lista de series de facturación.
 */
export const GET = withAuthGet(async (_request: NextRequest, _context: any, user: { userId: string; tenantId?: string }) => {
  try {
    const tenantId = user.tenantId
    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant no identificado' }, { status: 400 })
    }

    const series = await prisma.serieFacturacion.findMany({
      where: { tenantId },
      orderBy: { esPorDefecto: 'desc' },
      select: {
        serieId: true,
        prefijo: true,
        descripcion: true,
        consecutivo: true,
        activa: true,
        esPorDefecto: true,
        createdAt: true,
      },
    })

    return NextResponse.json(series)
  } catch (error) {
    console.error('Error al cargar series de facturación:', error)
    return NextResponse.json({ error: 'Error al cargar series' }, { status: 500 })
  }
})

/**
 * @description POST /api/series-facturacion - Crea una nueva serie de facturación.
 * @param {NextRequest} request - Request HTTP.
 * @returns {Promise<NextResponse>} Serie creada.
 */
export const POST = withAuthPost(async (request: NextRequest, _context: any, user: { userId: string; tenantId?: string }) => {
  try {
    const tenantId = user.tenantId
    if (!tenantId) {
      return NextResponse.json({ error: 'Tenant no identificado' }, { status: 400 })
    }

    const body: SerieInput = await request.json()

    if (!body.prefijo || !body.descripcion) {
      return NextResponse.json({ error: 'prefijo y descripcion son requeridos' }, { status: 400 })
    }

    const serie = await createSeriesForTenant(tenantId, body)

    return NextResponse.json(serie, { status: 201 })
  } catch (error) {
    if (error instanceof ActionError && error.code === 'DUPLICATE') return NextResponse.json({ error: error.message }, { status: 409 })
    console.error('Error al crear serie de facturación:', error)
    return NextResponse.json({ error: 'Error al crear serie' }, { status: 500 })
  }
})
