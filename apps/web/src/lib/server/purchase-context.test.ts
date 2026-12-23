import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import PurchaseContextFields from '#lib/components/PurchaseContextFields.svelte';
import { purchaseContext } from './purchase-context';

// odd/tasks/checkout-insights.md S2: the web sends with every order the page it started on, the host of
// the page's referrer and the seconds on it (two hidden fields a tiny script fills; empty without
// JavaScript) and the browser's user agent. The API checks every field again and adds the address.

const form = (fields: Record<string, string>) => {
	const body = new FormData();
	for (const [key, value] of Object.entries(fields)) body.set(key, value);
	return body;
};
const request = (userAgent?: string) => new Request('https://taller.example/sorteo', { method: 'POST', headers: userAgent ? { 'user-agent': userAgent } : {} });

describe('purchaseContext', () => {
	it('takes the page, the hidden fields and the user agent', () => {
		expect(purchaseContext(request('Mozilla/5.0 Instagram'), form({ ctxReferrer: 'l.instagram.com', ctxSeconds: '42' }), 'sorteo')).toEqual({
			page: 'sorteo',
			referrerHost: 'l.instagram.com',
			secondsOnPage: 42,
			userAgent: 'Mozilla/5.0 Instagram'
		});
	});

	it('without JavaScript (empty fields), a body or a user agent, sends nulls', () => {
		const none = { page: 'enlaces', referrerHost: null, secondsOnPage: null, userAgent: null };
		expect(purchaseContext(request(), form({ ctxReferrer: '', ctxSeconds: '' }), 'enlaces')).toEqual(none);
		expect(purchaseContext(request(), null, 'enlaces')).toEqual(none);
		expect(purchaseContext(request(), form({ ctxSeconds: '-3' }), 'enlaces')).toEqual(none);
		expect(purchaseContext(request(), form({ ctxSeconds: '9999999' }), 'enlaces')).toEqual(none);
	});

	it('cuts a long user agent and a long referrer', () => {
		const context = purchaseContext(request('a'.repeat(700)), form({ ctxReferrer: 'b'.repeat(400) }), 'checkout');
		expect(context.userAgent).toHaveLength(512);
		expect(context.referrerHost).toBeNull();
	});
});

describe('PurchaseContextFields', () => {
	it('renders the two hidden fields, empty until the script fills them', () => {
		const html = render(PurchaseContextFields).body;
		expect(html).toMatch(/<input type="hidden" name="ctxReferrer" value=""\s*\/?>/);
		expect(html).toMatch(/<input type="hidden" name="ctxSeconds" value=""\s*\/?>/);
	});
});
