import { NextRequest, NextResponse } from 'next/server'
import prisma from '@/lib/prisma'
import { z } from 'zod'
import { authenticateUser } from '@/lib/auth-middleware'
import { canAccessAccountingItem } from '@/lib/plan-access'
import { ActionError } from '@/lib/server-actions'
import { AccountingOperationsMutationService } from '@/features/contabilidad/services/accounting-operations-mutation-service'

// GET /api/contabilidad/transferencias - List bank transfers
export async function GET(request: NextRequest) {
  try {
    const authResultUser = await authenticateUser(request)
    if ('status' in authResultUser) return authResultUser as Response
    const user = authResultUser.user

    if (user.role !== 'admin' && !canAccessAccountingItem(user, 'Transferencias Bancarias')) {
      return NextResponse.json({ error: 'Prohibido' }, { status: 403 })
    }

    const tenantId = user.tenantId
    if (!tenantId) return NextResponse.json({ error: 'Tenant requerido' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const page = parseInt(searchParams.get('page') || '1')
    const limit = parseInt(searchParams.get('limit') || '10')
    const cuentaId = searchParams.get('cuentaId')
    const fechaDesde = searchParams.get('fechaDesde')
    const fechaHasta = searchParams.get('fechaHasta')

    const skip = (page - 1) * limit

    // Build where clause
    const where: any = { tenantId, cuentaOrigen: { tenantId }, cuentaDestino: { tenantId } }
    
    if (cuentaId) {
      where.OR = [
        { cuentaOrigenId: cuentaId },
        { cuentaDestinoId: cuentaId }
      ]
    }

    if (fechaDesde || fechaHasta) {
      where.fechaTransferencia = {}
      if (fechaDesde) {
        where.fechaTransferencia.gte = new Date(fechaDesde)
      }
      if (fechaHasta) {
        where.fechaTransferencia.lte = new Date(fechaHasta)
      }
    }

    const [transferencias, total] = await Promise.all([
      prisma.transferenciaBancaria.findMany({
        where,
        select: {
          transferenciaId: true,
          numeroComprobante: true,
          cuentaOrigenId: true,
          cuentaDestinoId: true,
          montoOrigen: true,
          monedaOrigen: true,
          montoDestino: true,
          monedaDestino: true,
          tasaCambio: true,
          motivo: true,
          descripcion: true,
          fechaTransferencia: true,
          comprobanteGenerado: true,
          rutaComprobante: true,
          createdAt: true,
          updatedAt: true,
          cuentaOrigen: {
            select: {
              cuentaId: true,
              nombreBanco: true,
              numeroCuenta: true,
              moneda: true
            }
          },
          cuentaDestino: {
            select: {
              cuentaId: true,
              nombreBanco: true,
              numeroCuenta: true,
              moneda: true
            }
          }
        },
        orderBy: {
          fechaTransferencia: 'desc'
        },
        skip,
        take: limit
      }),
      prisma.transferenciaBancaria.count({ where })
    ])

    // Convert Decimal amounts to numbers for proper JSON serialization
    const transferenciasFormateadas = transferencias.map((trans: any) => ({
      ...trans,
      montoOrigen: Number(trans.montoOrigen),
      montoDestino: Number(trans.montoDestino),
      tasaCambio: trans.tasaCambio ? Number(trans.tasaCambio) : null
    }))

    return NextResponse.json({
      transferencias: transferenciasFormateadas,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    })

  } catch (error) {
    console.error('Error fetching transferencias:', error)
    return NextResponse.json(
      { error: 'Error interno del servidor' },
      { status: 500 }
    )
  }
}

// POST /api/contabilidad/transferencias - Execute bank transfer
export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateUser(request)
    if ('status' in authResult) return authResult as Response
    const { transferencia } = await AccountingOperationsMutationService.createBankTransfer({
      input: await request.json(), user: authResult.user,
    })
    return NextResponse.json({ message: 'Transferencia ejecutada exitosamente', transferencia: {
      ...transferencia, montoOrigen: String(transferencia.montoOrigen), montoDestino: String(transferencia.montoDestino),
      tasaCambio: transferencia.tasaCambio == null ? null : String(transferencia.tasaCambio),
    } }, { status: 201 })
  } catch (error) {
    if (error instanceof ActionError) {
      const status = error.code === 'NOT_FOUND' ? 404
        : error.code === 'IDEMPOTENCY_CONFLICT' ? 409
        : ['FORBIDDEN', 'TENANT_REQUIRED', 'FEATURE_NOT_AVAILABLE'].includes(error.code) ? 403 : 400
      return NextResponse.json({ error: error.message, code: error.code }, { status })
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Datos inválidos', details: error.issues }, { status: 400 })
    }
    console.error('Error creating transferencia:', error)
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 })
  }
}
