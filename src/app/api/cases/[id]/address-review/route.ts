import { NextRequest, NextResponse } from 'next/server';
import { AddressDataUnavailableError, readPendingAddressReview } from '@/lib/address-protection';
import { ownsDemoCase, limitPublicWrite } from '@/lib/demo-session';
import { CaseBusyError, handleCustomerMessage } from '@/lib/orchestrator';
import { sanitizeCase } from '@/lib/safety';
import { getStore } from '@/lib/store';

export const dynamic = 'force-dynamic';

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie' } });
}

type Context = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, context: Context) {
  const { id } = await context.params;
  if (req.headers.get('sec-fetch-site') === 'cross-site' || !await ownsDemoCase(req, id)) {
    return reply({ error: 'Case not found.' }, 404);
  }
  try {
    const c = await getStore().getCase(id);
    return c ? reply({ review: readPendingAddressReview(c) }) : reply({ error: 'Case not found.' }, 404);
  } catch (err) {
    return reply({ error: err instanceof AddressDataUnavailableError ? err.message : 'Address review is unavailable.' }, 503);
  }
}

export async function POST(req: NextRequest, context: Context) {
  const { id } = await context.params;
  if (!await ownsDemoCase(req, id)) return reply({ error: 'Case not found.' }, 404);
  const denied = await limitPublicWrite(req, 'demo-chat', 90);
  if (denied) return denied;

  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const line1 = typeof body?.line1 === 'string' ? body.line1.trim() : '';
  const landmark = typeof body?.landmark === 'string' ? body.landmark.trim() : '';
  const city = typeof body?.city === 'string' ? body.city.trim() : '';
  const pincode = typeof body?.pincode === 'string' ? body.pincode.trim() : '';
  if (!line1 || !landmark || !city || !pincode ||
      line1.length > 200 || landmark.length > 120 || city.length > 80 || pincode.length > 12) {
    return reply({ error: 'Enter the address, landmark, city and pincode within the field limits.' }, 400);
  }
  try {
    const result = await handleCustomerMessage(id, 'Address details submitted privately.', {
      addressInput: { line1, landmark, city, pincode },
    });
    return reply({ case: sanitizeCase(result.caseRecord, true) });
  } catch (err) {
    const recoverable = err instanceof AddressDataUnavailableError || err instanceof CaseBusyError;
    return reply({ error: recoverable ? err.message : 'Could not prepare the address for review.' }, recoverable ? 503 : 500);
  }
}
