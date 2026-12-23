import { dev } from '$app/env';
import type { Cookies } from '@sveltejs/kit';
import { z } from 'zod';

/**
 * Remembers the last few purchases on this browser so the return page can show the status of the
 * one Mercado Pago came back from, also when another tab bought after it
 * (odd/tasks/direct-raffle-checkout.md S14). Newest first; a few short values keep the cookie far
 * under the browsers' 4 KB limit.
 */
const RECEIPT = 'sortea_receipt';
const KEEP = 5;

const receiptSchema = z.object({ reference: z.string().min(1).max(40), accessCode: z.string().min(1).max(40) });

export type Receipt = z.infer<typeof receiptSchema>;

/** The kept receipts, newest first. A cookie saved before S14 holds a single receipt object. */
function readReceipts(cookies: Cookies): Receipt[] {
	try {
		const value: unknown = JSON.parse(cookies.get(RECEIPT) ?? '[]');
		const list = Array.isArray(value) ? value : [value];
		return list.flatMap((candidate) => {
			const parsed = receiptSchema.safeParse(candidate);
			return parsed.success ? [{ reference: parsed.data.reference, accessCode: parsed.data.accessCode }] : [];
		});
	} catch {
		return [];
	}
}

export function saveReceipt(cookies: Cookies, receipt: Receipt) {
	const kept = [receipt, ...readReceipts(cookies).filter((saved) => saved.reference !== receipt.reference)].slice(0, KEEP);
	cookies.set(RECEIPT, JSON.stringify(kept), { path: '/', httpOnly: true, secure: !dev, sameSite: 'lax', maxAge: 60 * 60 * 6 });
}

/** The receipt of that purchase when this browser holds it; without a reference, the newest. */
export function findReceipt(cookies: Cookies, reference: string | null): Receipt | null {
	const receipts = readReceipts(cookies);
	return (reference ? receipts.find((receipt) => receipt.reference === reference) : receipts[0]) ?? null;
}
