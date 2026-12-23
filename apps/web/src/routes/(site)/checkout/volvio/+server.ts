import { json } from '@sveltejs/kit';
import { api } from '#lib/server/api.js';
import { findReceipt } from '#lib/server/receipt.js';
import type { RequestHandler } from './$types';

const noStore = { 'cache-control': 'private, no-store' };

/**
 * The buyer is back on /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md S2): the raffle
 * button tells the web, which relays the newest receipt this browser holds (the order the tap just created) to the
 * API, like the return from Mercado Pago (ADR 0028). Only a hint for the purchase context: it always answers 204
 * without a body, whatever the API says, and a browser without a receipt asks nothing.
 */
export const POST: RequestHandler = async (event) => {
	const receipt = findReceipt(event.cookies, null);
	if (receipt) {
		try {
			await api(event, '/checkout/orders/picker-return', { method: 'POST', body: receipt });
		} catch {
			// Never in the way of the page.
		}
	}
	return new Response(null, { status: 204, headers: noStore });
};

/** The reference of that purchase, for the WhatsApp message of the help (S1); never its access code. */
export const GET: RequestHandler = ({ cookies }) => json({ reference: findReceipt(cookies, null)?.reference ?? null }, { headers: noStore });
