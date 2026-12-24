import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { authenticateUser } from '@/lib/auth-middleware'
import { ActionError } from '@/lib/server-actions'
import { AccountingOperationsMutationService } from '@/features/contabilidad/services/accounting-operations-mutation-service'

export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateUser(request)
    if ('status' in authResult) return authResult as Response
    return NextResponse.json(await AccountingOperationsMutationService.validateBankTransfer(await request.json(), authResult.user))
  } catch (error) {
    if (error instanceof ActionError) {
      const status = ['FORBIDDEN', 'TENANT_REQUIRED', 'FEATURE_NOT_AVAILABLE'].includes(error.code) ? 403 : 400
      return NextResponse.json({ error: error.message, code: error.code }, { status })
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: 'Datos inválidos', details: error.issues }, { status: 400 })
    }
    console.error('Error validating transferencia:', error)
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 })
  }
}
