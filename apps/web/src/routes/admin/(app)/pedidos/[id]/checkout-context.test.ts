import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import OrderPage from './+page.svelte';

// odd/tasks/checkout-insights.md S2: platform admins see, collapsed in the order, how the buyer reached the
// payment, with the DB-IP attribution next to the location. The API sends it only to them; others get null.

const text = (html: string) =>
	html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const order = {
	id: 'o1',
	reference: 'TD-1',
	status: 'expired',
	origin: 'raffle_picker',
	currency: 'ARS',
	subtotalMinor: 100,
	deliveryFeeMinor: 0,
	totalMinor: 100,
	deliveryMethod: 'digital',
	createdAt: '2026-11-28T15:00:00Z',
	paidAt: null,
	piiVisible: true,
	hasBuyer: false,
	buyer: { firstName: 'Sin datos del comprador todavía', lastName: '', email: '', phone: null, province: null, city: null, document: null, address: null },
	items: [],
	payments: [],
	entries: [],
	entryDigits: 4,
	campaignTitle: null,
	consents: [],
	checkoutContext: null as unknown
};
const context = {
	page: 'sorteo',
	referrerHost: 'l.instagram.com',
	userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Instagram 334.0',
	inApp: 'instagram',
	browser: 'WebView',
	device: 'mobile',
	os: 'iOS',
	ipAddress: '190.12.34.56',
	country: 'AR',
	region: 'Córdoba',
	city: 'Río Cuarto',
	secondsOnPage: 95,
	returnedAt: '2026-11-28T15:04:00Z',
	returnStatus: 'rejected',
	returnCount: 2,
	pickerReturns: 3,
	createdAt: '2026-11-28T15:00:00Z'
};
const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view', 'orders.pii'] };
const shown = (checkoutContext: unknown) => render(OrderPage, { props: { data: { order: { ...order, checkoutContext }, session }, form: null } as never }).body;

describe('purchase context in the order (S2)', () => {
	it('shows the origin «Selección de chances»', () => {
		expect(text(shown(null))).toContain('Origen Selección de chances');
	});

	it('is a collapsed section for the sysadmin with every recorded field in es-AR', () => {
		const html = shown(context);
		const section = /<details class="checkout-context[^"]*"[^>]*>([\s\S]*?)<\/details>/.exec(html);
		expect(section, 'collapsed section').not.toBeNull();
		expect(html).not.toMatch(/<details class="checkout-context[^"]*"[^>]*\bopen\b/);
		const body = text(section![1]!);
		expect(body).toMatch(/^Contexto de la compra \(sysadmin\)/);
		for (const fragment of [
			'Página /sorteo',
			'Sitio de origen l.instagram.com',
			'App Instagram',
			'Navegador WebView',
			'Dispositivo Celular',
			'Sistema iOS',
			'Dirección IP 190.12.34.56',
			'Ubicación aproximada Río Cuarto, Córdoba, AR',
			'Ubicación aproximada por IP Geolocation by DB-IP',
			'Tiempo en la página 1 min 35 s',
			'Volvió de Mercado Pago 28/11/2026 12:04 · Rechazado · 2 veces',
			'Volvió sin pagar 3 veces',
			'User agent Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Instagram 334.0'
		]) {
			expect(body).toContain(fragment);
		}
		// The attribution links to DB-IP (CC BY 4.0).
		expect(section![1]).toMatch(/<a href="https:\/\/db-ip\.com"[^>]*>IP Geolocation by DB-IP<\/a>/);
	});

	it('says what is missing: no JavaScript, a plain browser, no return, the address erased', () => {
		const body = text(
			shown({ ...context, referrerHost: null, inApp: null, browser: 'Chrome', secondsOnPage: null, returnedAt: null, returnStatus: null, returnCount: 0, pickerReturns: 0, ipAddress: null, city: null, region: 'Córdoba' })
		);
		for (const fragment of ['Sitio de origen Sin datos', 'App Navegador del sistema', 'Tiempo en la página Sin datos', 'Volvió de Mercado Pago No volvió', 'Volvió sin pagar No', 'Dirección IP Sin datos', 'Ubicación aproximada Córdoba, AR']) {
			expect(body).toContain(fragment);
		}
	});

	it('is absent when the API sends none (every role but platform admins, and orders placed before)', () => {
		expect(shown(null)).not.toContain('Contexto de la compra');
	});
});

// odd/tasks/checkout-insights.md S5: "Deberiamos extendernos mas horizontalmente asi no hay que scrolear tanto para ver
// la informacion". The panel takes every column of the order's grid and lays its fields out in several columns, the
// user agent on a row of its own; one column on a narrow phone. Server rendering computes no layout, so the CSS is read.
// odd/tasks/picker-return-help.md S2: the returns to /sorteo or /enlaces without having paid, next to the Mercado Pago return.
describe('returns without paying (picker-return-help S2)', () => {
	it('says one return in the singular', () => {
		expect(text(shown({ ...context, pickerReturns: 1 }))).toContain('Volvió sin pagar 1 vez');
	});
});

describe('purchase context laid out horizontally (S5)', () => {
	const css = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8').replace(/\r\n/g, '\n').split('<style>')[1] ?? '';
	/** The declarations of a top-level rule of the page's style, by its exact selector. */
	const rule = (selector: string) => css.split('\n\t' + selector + ' {\n')[1]?.split('}')[0] ?? '';

	it('spans the whole order grid, with its fields in several columns and the user agent on its own row', () => {
		const html = shown(context);
		expect(html).toMatch(/<section class="panel context-panel[^"]*">(\s|<!--[\s\S]*?-->)*<details class="checkout-context[^"]*">/);
		expect(html).toMatch(/<summary[^>]*>Contexto de la compra \(sysadmin\)<\/summary>\s*<dl class="context-fields[^"]*">/);
		expect(html).toMatch(/<div class="wide[^"]*"><dt[^>]*>User agent<\/dt>/);
		expect(rule('.context-panel')).toContain('grid-column: 1 / -1;');
		expect(rule('.context-fields')).toContain('grid-template-columns: repeat(auto-fill, minmax(min(12rem, 100%), 1fr));');
		expect(rule('.context-fields .wide')).toContain('grid-column: 1 / -1;');
	});

	it('keeps its labels in order, still collapsed', () => {
		const html = shown(context);
		expect(html).not.toMatch(/<details class="checkout-context[^"]*"[^>]*\bopen\b/);
		const fields = /<dl class="context-fields[^"]*">([\s\S]*?)<\/dl>/.exec(html)?.[1] ?? '';
		expect([...fields.matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map((match) => match[1])).toEqual([
			'Página',
			'Sitio de origen',
			'App',
			'Navegador',
			'Dispositivo',
			'Sistema',
			'Dirección IP',
			'Ubicación aproximada',
			'Tiempo en la página',
			'Volvió de Mercado Pago',
			'Volvió sin pagar',
			'User agent'
		]);
	});
});
