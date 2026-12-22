import { POST as cancelarRestock } from '@/app/api/mobile/purchases/[id]/cancel/route';

export const dynamic = 'force-dynamic';

/** Reutiliza el motor de autorización e idempotencia; nunca elimina el documento. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return cancelarRestock(request, context);
}
