import type { Cookies } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ dev: false }));
const { findReceipt, saveReceipt } = await import('./receipt');

// odd/tasks/direct-raffle-checkout.md S14 (L9): a browser that bought in two tabs and paid the first
// one found no purchase on the return page, because the cookie held only the last receipt.

function cookieJar(initial?: string) {
	const values = new Map<string, string>(initial === undefined ? [] : [['sortea_receipt', initial]]);
	const cookies = {
		get: (name: string) => values.get(name),
		set: (name: string, value: string) => void values.set(name, value)
	} as unknown as Cookies;
	return { cookies, value: () => values.get('sortea_receipt') ?? '' };
}

const receipt = (index: number) => ({ reference: `MG-${String(index).padStart(8, '0')}`, accessCode: `CODE${String(index).padStart(6, '0')}` });

describe('receipts kept by the browser (S14)', () => {
	it('finds each of two purchases by its reference, and the newest without one', () => {
		const { cookies } = cookieJar();
		saveReceipt(cookies, receipt(1));
		saveReceipt(cookies, receipt(2));
		expect(findReceipt(cookies, receipt(1).reference)).toEqual(receipt(1));
		expect(findReceipt(cookies, receipt(2).reference)).toEqual(receipt(2));
		expect(findReceipt(cookies, null)).toEqual(receipt(2));
		expect(findReceipt(cookies, 'MG-OTHER000')).toBeNull();
	});

	it('keeps the five newest, a repeated purchase once and moved first, well under the cookie limit', () => {
		const { cookies, value } = cookieJar();
		for (let index = 1; index <= 7; index++) saveReceipt(cookies, receipt(index));
		saveReceipt(cookies, receipt(4));
		const kept = JSON.parse(value()) as unknown[];
		expect(kept).toEqual([receipt(4), receipt(7), receipt(6), receipt(5), receipt(3)]);
		expect(findReceipt(cookies, receipt(2).reference)).toBeNull();
		// The longest values the API gives, encoded as the cookie header carries them.
		const long = { reference: 'X'.repeat(40), accessCode: 'Y'.repeat(40) };
		for (let index = 0; index < 5; index++) saveReceipt(cookies, { ...long, reference: `${index}${long.reference.slice(1)}` });
		expect(encodeURIComponent(value()).length).toBeLessThan(1500);
	});

	it('still reads the single receipt a browser saved before, and adds new purchases to it', () => {
		const { cookies } = cookieJar(JSON.stringify(receipt(1)));
		expect(findReceipt(cookies, null)).toEqual(receipt(1));
		expect(findReceipt(cookies, receipt(1).reference)).toEqual(receipt(1));
		saveReceipt(cookies, receipt(2));
		expect(findReceipt(cookies, receipt(1).reference)).toEqual(receipt(1));
		expect(findReceipt(cookies, null)).toEqual(receipt(2));
	});

	it('reads nothing from a broken or foreign cookie, and saving over it starts afresh', () => {
		for (const value of ['{broken', '42', JSON.stringify({ reference: 1 }), JSON.stringify([{ reference: 'MG-1' }])]) {
			const { cookies } = cookieJar(value);
			expect(findReceipt(cookies, null)).toBeNull();
			saveReceipt(cookies, receipt(3));
			expect(findReceipt(cookies, null)).toEqual(receipt(3));
		}
	});
});
