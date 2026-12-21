import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as setIngredientesHandler, DELETE as deleteIngredienteHandler } from '../[id]/ingredientes/route'
import { prisma } from '@/lib/prisma'
import { calculateCostoUnitarioReceta } from '@/lib/utils/produccion'

// Mock prisma
vi.mock('@/lib/prisma', () => ({
  prisma: {
    $transaction: vi.fn(),
    receta: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    recetaIngrediente: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      delete: vi.fn(),
    },
    producto: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
  },
}))

// Mock auth middleware
type RecipeTestIdentity = { tenantId: string; role?: 'user'; planFeatures?: { unidades?: boolean } }
const recipeAuth = vi.hoisted(() => ({ current: { tenantId: 'tenant-1' } as RecipeTestIdentity }))
vi.mock('@/lib/auth-middleware', () => ({
  withAuthPost: (handler: (request: NextRequest, context: object, user: RecipeTestIdentity) => Promise<Response>) =>
    (request: NextRequest, context: object) => handler(request, context, recipeAuth.current),
  withAuth: (handler: Function) => handler,
}))

// Mock utility function
vi.mock('@/lib/utils/produccion', () => ({
  calculateCostoUnitarioReceta: vi.fn(),
  filterProductos: vi.fn(),
}))

// Mock unit converter
vi.mock('@/lib/utils/unit-converter', () => ({
  MASS_UNITS: ['g', 'kg', 'lb', 'oz'],
  VOLUME_UNITS: ['ml', 'L', 'fl oz', 'tsp', 'tbsp', 'cup'],
  convertToBase: (cantidad: number) => cantidad,
  convertBetweenUnits: (cantidad: number, from: string | null, to: string | null) => {
    if (from === 'g' && to === 'kg') return cantidad / 1000
    return cantidad
  },
}))

const FIXED_DATE = new Date('2024-01-01T00:00:00.000Z')

function createIngredientesRequest(
  recetaId: string,
  ingredientes: Array<Record<string, unknown>>
): NextRequest {
  return new NextRequest(`http://localhost/api/produccion/recetas/${recetaId}/ingredientes`, {
    method: 'POST',
    body: JSON.stringify({ ingredientes }),
  })
}

function paramsFor(recetaId: string): Promise<{ id: string }> {
  return Promise.resolve({ id: recetaId })
}

function buildRecetaBase({
  recetaId = 'receta-123',
  nombre = 'Receta Test',
  rendimiento = 1,
  costoUnitario = 0,
  precioCostoProductoFinal = 100,
}: {
  recetaId?: string
  nombre?: string
  rendimiento?: number
  costoUnitario?: number
  precioCostoProductoFinal?: number
} = {}) {
  return {
    recetaId,
    tenantId: 'tenant-1',
    nombre,
    rendimiento,
    costoUnitario,
    productoId: 'prod-final',
    instrucciones: null,
    tiempoPrep: null,
    createdAt: FIXED_DATE,
    updatedAt: FIXED_DATE,
    Producto: {
      id: 'prod-final',
      nombre: 'Producto Final',
      precioCosto: precioCostoProductoFinal,
    },
    // Fila minima a proposito: los tests solo asertan sobre estos campos.
  } as any
}

describe('POST /api/produccion/recetas/[id]/ingredientes - Agregar Ingredientes', () => {
  beforeEach(() => {
    recipeAuth.current = { tenantId: 'tenant-1' }
    vi.resetAllMocks()

    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma as never))
    vi.mocked(prisma.producto.findMany).mockResolvedValue([])
    vi.mocked(prisma.receta.findMany).mockResolvedValue([] as any)
  })

  it('debe agregar ingredientes y recalcular costoUnitario', async () => {
    const recetaId = 'receta-123'
    const productoId = 'prod-1'

    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(buildRecetaBase({
      recetaId,
      nombre: 'Receta Test',
      rendimiento: 2,
      precioCostoProductoFinal: 100,
    }))

    vi.mocked(prisma.recetaIngrediente.deleteMany).mockResolvedValueOnce({
      count: 0,
    })

    vi.mocked(prisma.recetaIngrediente.createMany).mockResolvedValueOnce({
      count: 1,
    })

    vi.mocked(prisma.producto.findMany).mockResolvedValueOnce([
      {
        id: productoId,
        nombre: 'Harina',
        precioCosto: 50,
        unidad: null,
      } as any,
    ])

    // Mock calculateCostoUnitarioReceta to return 75 ((100 + 50) / 2)
    vi.mocked(calculateCostoUnitarioReceta).mockReturnValueOnce(75)

    const mockRecetaActualizada = {
      recetaId,
      nombre: 'Receta Test',
      rendimiento: 2,
      costoUnitario: 75,
      productoId: 'prod-final',
      instrucciones: null,
      tiempoPrep: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      Producto: {
        id: 'prod-final',
        nombre: 'Producto Final',
      },
      RecetaIngrediente: [
        {
          id: 'ing-1',
          recetaId,
          productoId,
          cantidad: 1,
          unidadSimbolo: null,
          desperdicio: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          Producto: {
            id: productoId,
            nombre: 'Harina',
            precioCosto: 50,
            stock: 100,
          },
        },
      ],
    }

    vi.mocked(prisma.receta.update).mockResolvedValueOnce(mockRecetaActualizada as any)

    const request = createIngredientesRequest(recetaId, [
      {
        productoId,
        cantidad: 1,
        unidadSimbolo: null,
        desperdicio: 0,
      },
    ])

    const params = paramsFor(recetaId)

    const response = await setIngredientesHandler(request, { params })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.costoUnitario).toBe(75)
    expect(data.RecetaIngrediente).toHaveLength(1)
    expect(vi.mocked(calculateCostoUnitarioReceta)).toHaveBeenCalled()
  })

  it('debe retornar 404 si la receta no existe', async () => {
    const recetaId = 'receta-inexistente'

    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(null)

    const request = createIngredientesRequest(recetaId, [])

    const params = paramsFor(recetaId)

    const response = await setIngredientesHandler(request, { params })

    expect(response.status).toBe(404)
    const data = await response.json()
    expect(data.error).toContain('no encontrada')
  })

  it('debe rechazar payload inválido con status 400', async () => {
    const recetaId = 'receta-123'

    const request = createIngredientesRequest(recetaId, [
      {
        productoId: 'prod-1',
        cantidad: -1,
      },
    ])

    const params = paramsFor(recetaId)

    const response = await setIngredientesHandler(request, { params })

    expect(response.status).toBe(400)
    const data = await response.json()
    expect(data.error).toContain('inválido')
  })

  it('debe manejar múltiples ingredientes correctamente', async () => {
    const recetaId = 'receta-123'

    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(buildRecetaBase({
      recetaId,
      nombre: 'Receta Compleja',
      rendimiento: 4,
      precioCostoProductoFinal: 200,
    }))

    vi.mocked(prisma.recetaIngrediente.deleteMany).mockResolvedValueOnce({
      count: 0,
    })

    vi.mocked(prisma.recetaIngrediente.createMany).mockResolvedValueOnce({
      count: 2,
    })

    // Mock multiple producto lookups
    vi.mocked(prisma.producto.findMany).mockResolvedValueOnce([
      {
        id: 'prod-1',
        nombre: 'Harina',
        precioCosto: 100,
        unidad: { simbolo: 'kg' },
      } as any,
      {
        id: 'prod-2',
        nombre: 'Azúcar',
        precioCosto: 150,
        unidad: { simbolo: 'kg' },
      } as any,
    ])

    // Mock calculateCostoUnitarioReceta to return 112.5 ((200 + 100 + 150) / 4)
    vi.mocked(calculateCostoUnitarioReceta).mockReturnValueOnce(112.5)

    const mockRecetaActualizada = {
      recetaId,
      nombre: 'Receta Compleja',
      rendimiento: 4,
      costoUnitario: 112.5,
      productoId: 'prod-final',
      instrucciones: null,
      tiempoPrep: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      Producto: {
        id: 'prod-final',
        nombre: 'Producto Final',
      },
      RecetaIngrediente: [
        {
          id: 'ing-1',
          recetaId,
          productoId: 'prod-1',
          cantidad: 2,
          unidadSimbolo: 'kg',
          desperdicio: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          Producto: {
            id: 'prod-1',
            nombre: 'Harina',
            precioCosto: 100,
            stock: 500,
          },
        },
        {
          id: 'ing-2',
          recetaId,
          productoId: 'prod-2',
          cantidad: 1,
          unidadSimbolo: 'kg',
          desperdicio: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          Producto: {
            id: 'prod-2',
            nombre: 'Azúcar',
            precioCosto: 150,
            stock: 300,
          },
        },
      ],
    }

    vi.mocked(prisma.receta.update).mockResolvedValueOnce(mockRecetaActualizada as any)

    const request = createIngredientesRequest(recetaId, [
      {
        productoId: 'prod-1',
        cantidad: 2,
        unidadSimbolo: 'kg',
        desperdicio: 0,
      },
      {
        productoId: 'prod-2',
        cantidad: 1,
        unidadSimbolo: 'kg',
        desperdicio: 0,
      },
    ])

    const params = paramsFor(recetaId)

    const response = await setIngredientesHandler(request, { params })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.costoUnitario).toBe(112.5)
    expect(data.RecetaIngrediente).toHaveLength(2)
  })

  it('debe manejar array vacío de ingredientes', async () => {
    const recetaId = 'receta-123'

    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(buildRecetaBase({
      recetaId,
      nombre: 'Receta Vacía',
      rendimiento: 1,
      precioCostoProductoFinal: 100,
    }))

    vi.mocked(prisma.recetaIngrediente.deleteMany).mockResolvedValueOnce({
      count: 2,
    })

    // Mock calculateCostoUnitarioReceta to return 100 (solo producto final)
    vi.mocked(calculateCostoUnitarioReceta).mockReturnValueOnce(100)

    const mockRecetaActualizada = {
      recetaId,
      nombre: 'Receta Vacía',
      rendimiento: 1,
      costoUnitario: 100,
      productoId: 'prod-final',
      instrucciones: null,
      tiempoPrep: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      Producto: {
        id: 'prod-final',
        nombre: 'Producto Final',
      },
      RecetaIngrediente: [],
    }

    vi.mocked(prisma.receta.update).mockResolvedValueOnce(mockRecetaActualizada as any)

    const request = createIngredientesRequest(recetaId, [])

    const params = paramsFor(recetaId)

    const response = await setIngredientesHandler(request, { params })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.costoUnitario).toBe(100)
    expect(data.RecetaIngrediente).toHaveLength(0)
  })

  it('debe persistir en unidad canónica y retornar unitNormalizations', async () => {
    const recetaId = 'receta-123'

    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(buildRecetaBase({
      recetaId,
      nombre: 'Receta Normalizada',
      rendimiento: 1,
      precioCostoProductoFinal: 10,
    }))

    vi.mocked(prisma.recetaIngrediente.deleteMany).mockResolvedValueOnce({ count: 0 })
    vi.mocked(prisma.recetaIngrediente.createMany).mockResolvedValueOnce({ count: 1 })
    vi.mocked(prisma.producto.findMany).mockResolvedValueOnce([
      {
        id: 'prod-1',
        nombre: 'Harina',
        precioCosto: 20,
        unidad: { simbolo: 'kg' },
      } as any,
    ])
    vi.mocked(calculateCostoUnitarioReceta).mockReturnValueOnce(20)
    vi.mocked(prisma.receta.update).mockResolvedValueOnce({
      recetaId,
      nombre: 'Receta Normalizada',
      rendimiento: 1,
      costoUnitario: 20,
      productoId: 'prod-final',
      instrucciones: null,
      tiempoPrep: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      Producto: {
        id: 'prod-final',
        nombre: 'Producto Final',
      },
      RecetaIngrediente: [
        {
          id: 'ing-1',
          recetaId,
          productoId: 'prod-1',
          cantidad: 0.5,
          unidadSimbolo: 'kg',
          desperdicio: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
          Producto: {
            id: 'prod-1',
            nombre: 'Harina',
            precioCosto: 20,
            stock: 30,
          },
        },
      ],
    } as any)

    const request = createIngredientesRequest(recetaId, [
      {
        productoId: 'prod-1',
        cantidad: 500,
        unidadSimbolo: 'g',
        desperdicio: 0,
      },
    ])

    const response = await setIngredientesHandler(request, { params: paramsFor(recetaId) })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(data.unitNormalizations).toEqual([
      {
        productoId: 'prod-1',
        productoNombre: 'Harina',
        providedUnit: 'g',
        canonicalUnit: 'kg',
        originalCantidad: 500,
        normalizedCantidad: 0.5,
      },
    ])
    expect(vi.mocked(calculateCostoUnitarioReceta)).toHaveBeenCalledWith(
      10,
      [
        expect.objectContaining({
          productoId: 'prod-1',
          cantidad: 0.5,
          unidadSimbolo: 'kg',
        }),
      ],
      1
    )
  })

  it('normaliza un empaque configurado por producto a la unidad stock antes de guardar la receta', async () => {
    const recetaId = 'receta-factor'
    const productoId = 'prod-cereal'
    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(buildRecetaBase({ recetaId }) as any)
    vi.mocked(prisma.recetaIngrediente.deleteMany).mockResolvedValueOnce({ count: 0 })
    vi.mocked(prisma.recetaIngrediente.createMany).mockResolvedValueOnce({ count: 1 })
    vi.mocked(prisma.producto.findMany).mockResolvedValueOnce([{
      id: productoId,
      nombre: 'Cereal',
      precioCosto: 10,
      unidad: { simbolo: 'u', dimension: 'COUNT' },
      unidadesConversion: [{
        factorAStock: '12.00000000',
        unidad: { simbolo: 'caja', dimension: 'COUNT' },
      }],
    } as any])
    vi.mocked(calculateCostoUnitarioReceta).mockReturnValueOnce(120)
    vi.mocked(prisma.receta.update).mockResolvedValueOnce({
      ...buildRecetaBase({ recetaId }),
      RecetaIngrediente: [],
    } as any)

    recipeAuth.current = { role: 'user', tenantId: 'tenant-1', planFeatures: { unidades: true } }
    const response = await setIngredientesHandler(createIngredientesRequest(recetaId, [{
      productoId,
      cantidad: 2,
      unidadSimbolo: 'caja',
      desperdicio: 0,
    }]), { params: paramsFor(recetaId) })

    expect(response.status).toBe(200)
    expect(prisma.recetaIngrediente.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ cantidad: 24, unidadSimbolo: 'u' })],
    }))
    expect(calculateCostoUnitarioReceta).toHaveBeenCalledWith(
      expect.any(Number),
      [expect.objectContaining({ cantidad: 24, unidadSimbolo: 'u' })],
      expect.any(Number),
    )
  })

  it('exige el feature de unidades al usar una conversión por producto en una receta', async () => {
    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(buildRecetaBase() as any)
    vi.mocked(prisma.producto.findMany).mockResolvedValueOnce([{
      id: 'prod-cereal',
      nombre: 'Cereal',
      precioCosto: 10,
      unidad: { simbolo: 'u', dimension: 'COUNT' },
      unidadesConversion: [{
        factorAStock: '12',
        unidad: { simbolo: 'caja', dimension: 'COUNT' },
      }],
    } as any])

    recipeAuth.current = { role: 'user', tenantId: 'tenant-1', planFeatures: {} }
    const response = await setIngredientesHandler(createIngredientesRequest('receta-123', [{
      productoId: 'prod-cereal',
      cantidad: 1,
      unidadSimbolo: 'caja',
      desperdicio: 0,
    }]), { params: paramsFor('receta-123') })

    expect(response.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rechaza un cambio que crea el ciclo de subrecetas A → B → A sin persistirlo', async () => {
    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(buildRecetaBase({
      recetaId: 'A',
    }) as any)
    vi.mocked(prisma.receta.findMany).mockResolvedValue([
      {
        recetaId: 'A', tenantId: 'tenant-1', productoId: 'producto-A', rendimiento: 1,
        RecetaIngrediente: [],
      },
      {
        recetaId: 'B', tenantId: 'tenant-1', productoId: 'producto-B', rendimiento: 1,
        RecetaIngrediente: [
          { recetaIngredienteId: 'A', productoId: 'producto-A', cantidad: 1, desperdicio: 0 },
        ],
      },
    ] as any)

    const request = createIngredientesRequest('A', [{
      recetaIngredienteId: 'B',
      cantidad: 1,
      desperdicio: 0,
    }])
    const response = await setIngredientesHandler(request, { params: paramsFor('A') })
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data.code).toBe('BOM_CYCLE')
    expect(prisma.recetaIngrediente.deleteMany).not.toHaveBeenCalled()
    expect(prisma.recetaIngrediente.createMany).not.toHaveBeenCalled()
  })

  it('guarda la referencia a subreceta y conserva el producto terminado asociado', async () => {
    const root = buildRecetaBase({ recetaId: 'P' })
    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(root as any)
    vi.mocked(prisma.producto.findMany)
      .mockResolvedValueOnce([] as any)
      .mockResolvedValueOnce([{ id: 'producto-S' }] as any)
    vi.mocked(prisma.receta.findMany).mockResolvedValue([
      {
        recetaId: 'P', tenantId: 'tenant-1', productoId: 'producto-P', rendimiento: 1,
        RecetaIngrediente: [],
      },
      {
        recetaId: 'S', tenantId: 'tenant-1', productoId: 'producto-S', rendimiento: 1,
        nombre: 'Subreceta S', costoUnitario: 25, RecetaIngrediente: [],
      },
    ] as any)
    vi.mocked(prisma.receta.update).mockResolvedValueOnce({
      ...root,
      costoUnitario: 25,
      RecetaIngrediente: [],
    } as any)

    const request = createIngredientesRequest('P', [{
      recetaIngredienteId: 'S',
      cantidad: 2,
      desperdicio: 0,
    }])
    const response = await setIngredientesHandler(request, { params: paramsFor('P') })

    expect(response.status).toBe(200)
    expect(prisma.recetaIngrediente.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({
        productoId: 'producto-S',
        recetaIngredienteId: 'S',
        cantidad: 2,
      })],
    }))
  })

  it('rechaza una fila de subreceta con unidad null cuando el producto final es de masa', async () => {
    const root = buildRecetaBase({ recetaId: 'P' })
    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(root as any)
    vi.mocked(prisma.receta.findMany).mockResolvedValue([
      {
        recetaId: 'P', tenantId: 'tenant-1', productoId: 'producto-P', rendimiento: 1,
        RecetaIngrediente: [],
      },
      {
        recetaId: 'S', tenantId: 'tenant-1', productoId: 'producto-S', rendimiento: 1,
        nombre: 'Subreceta S', costoUnitario: 25, RecetaIngrediente: [],
        Producto: {
          id: 'producto-S',
          nombre: 'Subproducto',
          unidad: { simbolo: 'kg', dimension: 'MASS' },
          unidadesConversion: [],
        },
      },
    ] as any)

    const request = createIngredientesRequest('P', [{
      recetaIngredienteId: 'S',
      cantidad: 2,
      unidadSimbolo: null,
      desperdicio: 0,
    }])
    const response = await setIngredientesHandler(request, { params: paramsFor('P') })
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data.unitErrors).toEqual([{
      productoId: 'producto-S',
      productoNombre: 'Subproducto',
      providedUnit: null,
      canonicalUnit: 'kg',
      reason: 'missing_unit',
    }])
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.recetaIngrediente.createMany).not.toHaveBeenCalled()
  })

  it('normaliza una fila de subreceta a la unidad del producto final antes de guardar', async () => {
    const root = buildRecetaBase({ recetaId: 'P' })
    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(root as any)
    vi.mocked(prisma.producto.findMany)
      .mockResolvedValueOnce([] as any)
      .mockResolvedValueOnce([{ id: 'producto-S' }] as any)
    vi.mocked(prisma.receta.findMany).mockResolvedValue([
      {
        recetaId: 'P', tenantId: 'tenant-1', productoId: 'producto-P', rendimiento: 1,
        RecetaIngrediente: [],
      },
      {
        recetaId: 'S', tenantId: 'tenant-1', productoId: 'producto-S', rendimiento: 1,
        nombre: 'Subreceta S', costoUnitario: 25, RecetaIngrediente: [],
        Producto: {
          id: 'producto-S',
          nombre: 'Subproducto',
          unidad: { simbolo: 'kg', dimension: 'MASS' },
          unidadesConversion: [],
        },
      },
    ] as any)
    vi.mocked(prisma.receta.update).mockResolvedValueOnce({
      ...root,
      costoUnitario: 25,
      RecetaIngrediente: [],
    } as any)

    const request = createIngredientesRequest('P', [{
      recetaIngredienteId: 'S',
      cantidad: 500,
      unidadSimbolo: 'g',
      desperdicio: 0,
    }])
    const response = await setIngredientesHandler(request, { params: paramsFor('P') })

    expect(response.status).toBe(200)
    expect(prisma.recetaIngrediente.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({
        productoId: 'producto-S',
        recetaIngredienteId: 'S',
        cantidad: 0.5,
        unidadSimbolo: 'kg',
      })],
    }))
  })

  it('debe rechazar ingredientes incompatibles con unitErrors y sin persistir cambios', async () => {
    const recetaId = 'receta-123'

    vi.mocked(prisma.receta.findUnique).mockResolvedValueOnce(buildRecetaBase({
      recetaId,
      nombre: 'Receta Inválida',
      rendimiento: 1,
      precioCostoProductoFinal: 10,
    }))

    vi.mocked(prisma.producto.findMany).mockResolvedValueOnce([
      {
        id: 'prod-1',
        nombre: 'Harina',
        precioCosto: 20,
        unidad: { simbolo: 'kg' },
      } as any,
    ])

    const request = createIngredientesRequest(recetaId, [
      {
        productoId: 'prod-1',
        cantidad: 1,
        unidadSimbolo: 'L',
        desperdicio: 0,
      },
    ])

    const response = await setIngredientesHandler(request, { params: paramsFor(recetaId) })
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data.error).toContain('unidades')
    expect(data.unitErrors).toEqual([
      {
        productoId: 'prod-1',
        productoNombre: 'Harina',
        providedUnit: 'L',
        canonicalUnit: 'kg',
        reason: 'incompatible_category',
      },
    ])
    expect(vi.mocked(prisma.$transaction)).not.toHaveBeenCalled()
    expect(vi.mocked(prisma.recetaIngrediente.deleteMany)).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/produccion/recetas/[id]/ingredientes - Eliminar Ingrediente', () => {
  beforeEach(() => {
    recipeAuth.current = { tenantId: 'tenant-1' }
    vi.resetAllMocks()
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma as never))
  })

  it('debe eliminar un ingrediente y recalcular costoUnitario', async () => {
    const mockReceta = {
      ...buildRecetaBase({ recetaId: 'receta-123', rendimiento: 2, precioCostoProductoFinal: 100 }),
      RecetaIngrediente: [
        { id: 'ing-1', productoId: 'prod-1', cantidad: 2, unidadSimbolo: 'kg', desperdicio: 0, Producto: { precioCosto: 50 } },
        { id: 'ing-2', productoId: 'prod-2', cantidad: 1, unidadSimbolo: 'L', desperdicio: 0.1, Producto: { precioCosto: 30 } },
      ],
    }
    vi.mocked(prisma.receta.findUnique as any).mockResolvedValue(mockReceta)
    vi.mocked(prisma.recetaIngrediente.delete as any).mockResolvedValue({})
    vi.mocked(prisma.receta.update as any).mockResolvedValue({
      ...mockReceta,
      RecetaIngrediente: [
        { productoId: 'prod-1', cantidad: 2, Producto: { precioCosto: 50 } },
      ],
    })
    vi.mocked(calculateCostoUnitarioReceta as any).mockReturnValue(150)

    const request = deleteRequestFor('receta-123', 'prod-2')
    const response = await deleteIngredienteHandler(request, { params: paramsFor('receta-123') })
    const data = await response.json()

    expect(response.status).toBe(200)
    expect(vi.mocked(prisma.recetaIngrediente.delete)).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ing-2' } })
    )
    expect(vi.mocked(calculateCostoUnitarioReceta)).toHaveBeenCalled()
    expect(data).toBeDefined()
  })

  it('debe retornar 400 si falta productoId', async () => {
    const request = new NextRequest(
      'http://localhost/api/produccion/recetas/receta-123/ingredientes',
      { method: 'DELETE' }
    )
    const response = await deleteIngredienteHandler(request, { params: paramsFor('receta-123') })
    const data = await response.json()

    expect(response.status).toBe(400)
    expect(data.error).toBe('productoId es requerido como query param.')
  })

  it('debe retornar 404 si la receta no existe', async () => {
    vi.mocked(prisma.receta.findUnique as any).mockResolvedValue(null)

    const request = deleteRequestFor('receta-no-existe', 'prod-1')
    const response = await deleteIngredienteHandler(request, { params: paramsFor('receta-no-existe') })
    const data = await response.json()

    expect(response.status).toBe(404)
    expect(data.error).toBe('Receta no encontrada.')
  })

  it('debe retornar 404 si el ingrediente no está en la receta', async () => {
    const mockReceta = {
      ...buildRecetaBase({ recetaId: 'receta-123', rendimiento: 1 }),
      RecetaIngrediente: [
        { id: 'ing-1', productoId: 'prod-1', cantidad: 2, Producto: { precioCosto: 50 } },
      ],
    }
    vi.mocked(prisma.receta.findUnique as any).mockResolvedValue(mockReceta)

    const request = deleteRequestFor('receta-123', 'prod-inexistente')
    const response = await deleteIngredienteHandler(request, { params: paramsFor('receta-123') })
    const data = await response.json()

    expect(response.status).toBe(404)
    expect(data.error).toBe('Ingrediente no encontrado en la receta.')
  })
})

// Helper for DELETE requests
function deleteRequestFor(recetaId: string, productoId: string): NextRequest {
  return new NextRequest(
    `http://localhost/api/produccion/recetas/${recetaId}/ingredientes?productoId=${productoId}`,
    { method: 'DELETE' }
  )
}
