import { api } from '#lib/server/api.js';
import { findReceipt } from '#lib/server/receipt.js';
import type { RequestHandler } from './$types';

const noStore = { 'cache-control': 'private, no-store' };

/**
 * The purchase ticket of the order this browser holds, as a download (odd/tasks/hotfix-2026-12-20.md S3):
 * the API draws it from the receipt (ADR 0023), never from the reference alone. The return page shows it
 * and its "Descargar mi ticket" link points here. A refusal keeps its status and passes no body on.
 */
export const GET: RequestHandler = async (event) => {
	const receipt = findReceipt(event.cookies, event.url.searchParams.get('ref'));
	if (!receipt) return new Response(null, { status: 404, headers: noStore });
	const result = await api<ArrayBuffer>(event, '/checkout/orders/ticket', { method: 'POST', body: receipt, binary: true });
	if (!result.ok) return new Response(null, { status: [404, 409, 429].includes(result.status) ? result.status : 503, headers: noStore });
	const name = `chances-${receipt.reference.replace(/[^A-Za-z0-9-]/g, '')}.png`;
	return new Response(result.data, { headers: { 'content-type': 'image/png', 'content-disposition': `attachment; filename="${name}"`, ...noStore } });
};
