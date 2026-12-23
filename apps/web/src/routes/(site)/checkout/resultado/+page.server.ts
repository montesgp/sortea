import { api } from '#lib/server/api.js';
import { findReceipt } from '#lib/server/receipt.js';
import type { PageServerLoad } from './$types';

interface OrderStatus {
	reference: string;
	status: string;
	totalMinor: number;
	currency: string;
	/** Masked; null for a direct-link order whose Mercado Pago payer gave no email, or while it waits (odd/tasks/direct-raffle-checkout.md S6). */
	email: string | null;
	createdAt: string;
	items: { name: string; quantity: number; kind: string; lineTotalMinor: number }[];
	entries: number[];
	/** Coupon digits of the order's campaign (ADR 0014 §1). */
	entryDigits: number;
	/** The chances the purchase gives: reserved while it waits, allocated once paid (S7). */
	chances: { count: number; campaign: string } | null;
}

/**
 * Return page after Mercado Pago. The query string is never trusted: the
 * status shown is the one the API holds, confirmed only by a verified
 * webhook (AC-03). `?ref=` picks which of this browser's recent purchases to show, the newest
 * without it (odd/tasks/direct-raffle-checkout.md S14).
 */
export const load: PageServerLoad = async (event) => {
	const unknown = { order: null, accessCode: null, reference: null, unavailable: false };
	const ref = event.url.searchParams.get('ref');
	const receipt = findReceipt(event.cookies, ref);
	if (!receipt) return unknown;
	// Back from Mercado Pago (its return address carries `?ref=`; the site's own links add `consulta`): the purchase context
	// records the return and the status Mercado Pago put in the address (odd/tasks/checkout-insights.md S2). Never awaited
	// for the page and never shown: a refusal or a failure changes nothing here.
	// The page's own status refreshes while the payment waits are data requests, not returns.
	if (ref && !event.url.searchParams.has('consulta') && !event.isDataRequest) void recordReturn(event, receipt, event.url.searchParams);
	const result = await api<OrderStatus>(event, '/checkout/orders/status', { method: 'POST', body: receipt });
	if (result.ok) return { order: result.data, accessCode: receipt.accessCode, reference: receipt.reference, unavailable: false };
	// The browser holds this order: a status the API cannot give now (rate limit, outage) is not
	// "no order" (S7, owner feedback 2026-11-11b). Only an order the API does not know is not found.
	if (result.status === 404) return unknown;
	return { order: null, accessCode: receipt.accessCode, reference: receipt.reference, unavailable: true };
};

async function recordReturn(event: Parameters<PageServerLoad>[0], receipt: { reference: string; accessCode: string }, query: URLSearchParams): Promise<void> {
	// Mercado Pago writes the literal "null" when it has no status (seen in staging).
	const given = (name: string) => {
		const value = query.get(name);
		return value && value !== 'null' ? value : null;
	};
	const status = given('status') ?? given('collection_status');
	try {
		await api(event, '/checkout/orders/return', { method: 'POST', body: { ...receipt, status } });
	} catch {
		// Only a hint for the purchase context.
	}
}
