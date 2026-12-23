import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import CheckoutPage from './+page.svelte';

// odd/tasks/direct-raffle-checkout.md S21: a field of a form row stacks its label, input, format
// checks, hint and error on rows of a shared subgrid (apps/web/src/lib/styles/app.css). A field
// with more children than the tracks it spans puts the extra ones on its last track, on top of
// each other: the document number's error covered its hint. Every field of the checkout, with
// all its errors shown, must fit the tracks app.css lets it span.

const VOID = new Set(['input', 'br', 'img', 'hr', 'meta', 'link', 'source', 'col', 'area', 'wbr']);

/** The number of element children of each `<div class="field">` directly inside a `<div class="row ...">`. */
function rowFieldChildren(html: string): number[] {
	const clean = html.replace(/<!--[\s\S]*?-->/g, '');
	const stack: { isRow: boolean; isField: boolean; children: number }[] = [];
	const found: number[] = [];
	for (const match of clean.matchAll(/<(\/?)([a-zA-Z0-9-]+)([^>]*?)(\/?)>/g)) {
		const [, closing, rawTag, attributes, selfClosing] = match;
		const tag = rawTag!.toLowerCase();
		if (closing) {
			const node = stack.pop();
			if (node?.isField) found.push(node.children);
			continue;
		}
		const parent = stack.at(-1);
		if (parent) parent.children++;
		if (VOID.has(tag) || selfClosing) continue;
		const classes = /class="([^"]*)"/.exec(attributes!)?.[1]?.split(/\s+/) ?? [];
		const isDiv = tag === 'div';
		stack.push({ isRow: isDiv && classes.includes('row'), isField: isDiv && classes.includes('field') && Boolean(parent?.isRow), children: 0 });
	}
	return found;
}

/** The most tracks app.css lets a row field span: 2, or N for every `:has(> :nth-child(N))` rule. */
function maxSpannedTracks(): number {
	const css = readFileSync(new URL('../../../lib/styles/app.css', import.meta.url), 'utf8');
	const spans = [...css.matchAll(/\.row > \.field:has\(> :nth-child\((\d+)\)\)\s*\{\s*grid-row: span (\d+);/g)].map((match) => {
		expect(match[1]).toBe(match[2]);
		return Number(match[2]);
	});
	return Math.max(2, ...spans);
}

const quote = {
	ok: true,
	currency: 'ARS',
	lines: [{ variantId: '00000000-0000-4000-8000-000000000001', name: 'Manual Taller Demo', kind: 'physical', quantity: 1, unitPriceMinor: 1_200_000, lineTotalMinor: 1_200_000 }],
	subtotalMinor: 1_200_000,
	deliveryFeeMinor: 0,
	totalMinor: 1_200_000,
	requiresDelivery: true,
	chances: null
};
const site = { organization: { name: 'Taller Demo' }, delivery: { pickupEnabled: true, shippingEnabled: true, shippingFeeMinor: 50_000 } };
const errors = Object.fromEntries(
	['email', 'firstName', 'lastName', 'phone', 'documentType', 'documentNumber', 'country', 'province', 'city', 'street', 'number', 'postalCode', 'deliveryMethod'].map((field) => [
		field,
		'Revisá este dato'
	])
);

describe('checkout form rows (S21)', () => {
	it('every field of a row, with its error shown, fits the subgrid tracks app.css lets it span', () => {
		const form = { step: 'details', values: { email: 'juana@example.com', documentType: 'DNI', documentNumber: '381945' }, errors };
		const html = render(CheckoutPage, { props: { data: { quote, countries: ['AR'], subdivisions: [], attempt: null, closed: null, site }, form } as never }).body;
		const fields = rowFieldChildren(html);
		expect(fields.length).toBeGreaterThan(0);
		const tracks = maxSpannedTracks();
		const widest = Math.max(...fields);
		// The document number has label, input, format checks, hint and error: five.
		expect(widest).toBeGreaterThanOrEqual(5);
		expect(widest).toBeLessThanOrEqual(tracks);
	});
});
