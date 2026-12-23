import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/order-buyer-data.md T2: the owner sets the buyer's first and last name by hand (S3), with
// orders.manage and orders.pii (S3). Deleting an expired order (S4) lives in the orders list now.
const adminApi = vi.fn();
const adminLoad = vi.fn();
vi.mock('#lib/server/admin.js', () => ({
	adminApi: (...args: unknown[]) => adminApi(...args),
	adminLoad: (...args: unknown[]) => adminLoad(...args)
}));

const { actions, load } = await import('./+page.server');
const OrderPage = (await import('./+page.svelte')).default;

const text = (html: string) =>
	html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.replace(/ ([.,:])/g, '$1')
		.trim();

const order = {
	id: '11111111-1111-4111-8111-111111111111',
	reference: 'TD-ABC123',
	status: 'paid',
	origin: 'direct_link',
	currency: 'ARS',
	subtotalMinor: 100,
	deliveryFeeMinor: 0,
	totalMinor: 100,
	deliveryMethod: 'digital',
	createdAt: '2026-10-25T15:00:00Z',
	paidAt: '2026-10-25T15:01:00Z',
	piiVisible: true,
	hasBuyer: true,
	buyer: { firstName: '', lastName: '', email: 'juana@example.com', phone: null, province: null, city: null, document: 'CUIL 27301234565', address: null },
	items: [],
	payments: [],
	entries: [],
	entryDigits: 4,
	campaignTitle: null,
	consents: [],
	resendable: false,
	deletion: { allowed: false, reason: 'Solo se eliminan pedidos vencidos.' }
};

const owner = ['orders.view', 'orders.pii', 'orders.resend', 'orders.manage'];
const session = (permissions: string[]) => ({ organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions });

const page = (options: { permissions?: string[]; form?: Record<string, unknown> | null; named?: boolean; order?: Record<string, unknown> } = {}) =>
	render(OrderPage, {
		props: {
			data: { order: { ...order, ...options.order }, session: session(options.permissions ?? owner), resent: false, named: options.named ?? false },
			form: options.form ?? null
		} as never
	}).body;

const nameForm = (html: string) => /<details class="edit-name[^"]*"[\s\S]*?<\/details>/.exec(html)?.[0] ?? null;
const deletion = (html: string) => /<section class="panel[^"]*" id="eliminar">[\s\S]*?<\/section>/.exec(html)?.[0] ?? null;

function fakeEvent(action: string, form: Record<string, string>, search = '') {
	return {
		params: { id: order.id },
		url: new URL(`https://demo.localhost/admin/pedidos/${order.id}${search}`),
		request: new Request(`https://demo.localhost/admin/pedidos/${order.id}?/${action}`, { method: 'POST', body: new URLSearchParams(form) })
	} as never;
}

beforeEach(() => {
	adminApi.mockReset();
	adminLoad.mockReset();
});

describe('"Editar nombre" in the buyer card (S3)', () => {
	it('shows with orders.manage and orders.pii: first and last name, filled with the current ones', () => {
		const html = nameForm(page({ order: { buyer: { ...order.buyer, firstName: 'COMPRADOR DE PRUEBA', nameSource: 'card' } } }))!;
		expect(html).not.toBeNull();
		expect(html).toMatch(/<summary[^>]*>Editar nombre<\/summary>/);
		expect(html).toMatch(/<form method="POST" action="\?\/buyerName"/);
		expect(html).toMatch(/<input id="buyer-first-name" name="firstName"[^>]*maxlength="80"[^>]*value="COMPRADOR DE PRUEBA"/);
		expect(html).toMatch(/<input id="buyer-last-name" name="lastName"[^>]*maxlength="80"[^>]*value=""/);
		expect(text(html)).toContain('Guardar nombre');
	});

	it('is hidden without orders.manage, without orders.pii, and on an order with no buyer yet', () => {
		expect(nameForm(page({ permissions: ['orders.view', 'orders.pii', 'orders.resend'] }))).toBeNull();
		expect(nameForm(page({ permissions: ['orders.view', 'orders.manage'] }))).toBeNull();
		expect(nameForm(page({ order: { hasBuyer: false, status: 'pending_payment' } }))).toBeNull();
		expect(page({ permissions: ['orders.view', 'orders.pii'] })).not.toContain('?/buyerName');
	});

	it('after saving, says so, and the name carries its source label', () => {
		const html = page({ named: true, order: { buyer: { ...order.buyer, firstName: 'Juana', lastName: 'Pérez', nameSource: 'manual' } } });
		expect(text(html)).toContain('Nombre Juana Pérez (cargado a mano)');
		expect(html).toMatch(/<div class="notice ok dismissible" role="status"><div class="notice-message">(?:<!---->)?Nombre guardado\.(?:<!---->)?<\/div>/);
	});

	it('a refused name shows its message, opens the form and keeps what was typed', () => {
		const html = nameForm(page({ form: { action: 'buyerName', ok: false, firstName: 'Juana', lastName: '', message: 'Ingresá el apellido' } }))!;
		expect(html).toMatch(/<details class="edit-name[^"]*" open/);
		expect(html).toMatch(/<p class="notice error[^"]*" role="alert">Ingresá el apellido<\/p>/);
		expect(html).toMatch(/<input id="buyer-first-name"[^>]*value="Juana"/);
	});
});

describe('buyerName action', () => {
	it('checks the names in Spanish before calling the API', async () => {
		const result = (await actions.buyerName(fakeEvent('buyerName', { firstName: ' Juana ', lastName: '  ' }))) as { status: number; data: unknown };
		expect(result).toMatchObject({ status: 400, data: { action: 'buyerName', ok: false, firstName: 'Juana', lastName: '', message: 'Ingresá el apellido' } });
		expect(adminApi).not.toHaveBeenCalled();
	});

	it('saves through the API, trimmed, and redirects (303) to the order with its notice', async () => {
		adminApi.mockResolvedValue({ ok: true, status: 200, data: { firstName: 'Juana', lastName: 'Pérez', nameSource: 'manual', contactNameUpdated: true } });
		const event = fakeEvent('buyerName', { firstName: ' Juana ', lastName: ' Pérez ' });
		await expect(actions.buyerName(event)).rejects.toMatchObject({ status: 303, location: `/admin/pedidos/${order.id}?nombre=listo` });
		expect(adminApi).toHaveBeenCalledWith(event, `/admin/orders/${order.id}/buyer-name`, { method: 'PATCH', body: { firstName: 'Juana', lastName: 'Pérez' } });
	});

	it("reports the API's refusal in place", async () => {
		adminApi.mockResolvedValue({ ok: false, status: 409, code: 'order_without_buyer', message: 'Este pedido todavía no tiene comprador: el nombre se carga cuando se acredita el pago.' });
		const result = (await actions.buyerName(fakeEvent('buyerName', { firstName: 'Juana', lastName: 'Pérez' }))) as { status: number; data: unknown };
		expect(result).toMatchObject({ status: 409, data: { action: 'buyerName', ok: false, message: 'Este pedido todavía no tiene comprador: el nombre se carga cuando se acredita el pago.' } });
	});
});

// odd/tasks/owner-feedback-2026-11-27.md S1: deleting moved to the orders list; the detail no longer offers it.
describe('no "Eliminar pedido" in the detail (owner-feedback-2026-11-27 S1)', () => {
	it('has no delete section nor action, even on a deletable expired order', () => {
		const html = page({ order: { status: 'expired', paidAt: null, deletion: { allowed: true, reason: null } } });
		expect(deletion(html)).toBeNull();
		expect(html).not.toContain('?/deleteOrder');
		expect(html).not.toContain('Eliminar pedido');
		expect('deleteOrder' in actions).toBe(false);
	});
});

describe('order page load', () => {
	it('reads the notice of a saved name from the address it redirected to', async () => {
		adminLoad.mockResolvedValue(order);
		expect(await load(fakeEvent('', {}, '?nombre=listo'))).toEqual({ order, resent: false, named: true, back: '/admin/pedidos', backQuery: '' });
		expect(await load(fakeEvent('', {}))).toEqual({ order, resent: false, named: false, back: '/admin/pedidos', backQuery: '' });
	});
});
