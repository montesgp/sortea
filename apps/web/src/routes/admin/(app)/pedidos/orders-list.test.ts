import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/owner-feedback-2026-11-17.md, S1: the orders list shows paid orders by default;
// "Todos" lists every status and stays in the address.
const api = vi.fn();
vi.mock('#lib/server/admin-session.js', () => ({ adminToken: async () => 'token' }));
vi.mock('#lib/server/api.js', () => ({ api: (...args: unknown[]) => api(...args) }));

const { actions, load } = await import('./+page.server');
const OrdersPage = (await import('./+page.svelte')).default;

const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view'] };

/** The browser's cookies, with what the page set and deleted (owner-feedback-2026-11-29 S2). */
function jar(initial: Record<string, string> = {}) {
	const values: Record<string, string> = { ...initial };
	return {
		values,
		get: (name: string) => values[name],
		set: vi.fn((name: string, value: string) => void (values[name] = value)),
		delete: vi.fn((name: string) => void delete values[name])
	};
}

/** The query the page sent to the API, and what the page returned for the form. */
async function list(search: string, result: Record<string, unknown> = {}, cookies = jar()) {
	api.mockResolvedValue({ ok: true, status: 200, data: { orders: [], page: 1, pageSize: 25, total: 0, ...result } });
	const event = { url: new URL(`https://demo.localhost/admin/pedidos${search}`), cookies } as never;
	const data = (await load(event)) as { result: Record<string, unknown>; error: string | null; filters: Record<string, string> };
	const [, path] = api.mock.calls.at(-1)!;
	return { query: new URL(path as string, 'https://api.local').searchParams, data };
}

const page = (data: Awaited<ReturnType<typeof list>>['data']) => render(OrdersPage, { props: { data: { ...data, session } } as never }).body;
const selected = (html: string) => /<select id="status"[\s\S]*?<\/select>/.exec(html)![0].match(/<option value="([^"]*)" selected/g);

beforeEach(() => api.mockReset());

describe('orders list status filter (S1)', () => {
	it('asks for paid orders when the address has no status, and selects "Pagada"', async () => {
		const { query, data } = await list('');
		expect(query.get('status')).toBe('paid');
		expect(data.filters.status).toBe('paid');
		const html = page(data);
		expect(selected(html)).toEqual(['<option value="paid" selected']);
		expect(html).not.toContain('Limpiar');
	});

	it('lists every status with "Todos", which is an option of its own', async () => {
		const { query, data } = await list('?status=todos');
		expect(query.has('status')).toBe(false);
		expect(data.filters.status).toBe('todos');
		const html = page(data);
		expect(html).toMatch(/<option value="todos" selected[^>]*>Todos<\/option>/);
		expect(html).not.toContain('<option value=""');
		expect(html).toContain('href="/admin/pedidos?limpiar=1">Limpiar</a>');
	});

	it('keeps a specific status', async () => {
		const { query, data } = await list('?status=pending_payment');
		expect(query.get('status')).toBe('pending_payment');
		expect(selected(page(data))).toEqual(['<option value="pending_payment" selected']);
	});

	it('keeps the filter in the pagination links, "Todos" included', async () => {
		for (const [search, status] of [
			['', 'paid'],
			['?status=todos&q=TD', 'todos'],
			['?status=expired', 'expired']
		] as const) {
			const { data } = await list(search, { page: 2, total: 80 });
			const html = page(data);
			expect(html, search).toContain(`href="?status=${status}${search.includes('q=') ? '&amp;q=TD' : ''}&amp;page=1">Anterior</a>`);
			expect(html, search).toContain(`href="?status=${status}${search.includes('q=') ? '&amp;q=TD' : ''}&amp;page=3">Siguiente</a>`);
		}
	});

	it('forwards the page number with the default filter', async () => {
		const { query } = await list('?page=2');
		expect(query.get('status')).toBe('paid');
		expect(query.get('page')).toBe('2');
	});
});

// odd/tasks/direct-raffle-checkout.md S1, S7: every order says where it came from, and a direct-link
// order waiting for its payment names the buyer it does not have yet.
describe('orders list origin (S7)', () => {
	const row = (extra: Record<string, unknown>) => ({
		id: 'o1',
		reference: 'TD-1',
		status: 'paid',
		totalMinor: 550_000,
		currency: 'ARS',
		deliveryMethod: 'digital',
		buyer: 'Juana P.',
		email: 'ju***@example.com',
		province: 'Córdoba',
		createdAt: '2026-11-26T12:00:00Z',
		paidAt: '2026-11-26T12:01:00Z',
		origin: 'cart',
		buyerEmailMissing: false,
		...extra
	});
	const cells = (html: string) =>
		[...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].slice(1).map((match) => [...match[1]!.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => cell[1]!.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()));

	it('shows Carrito, Enlace directo or Selección de chances in its own column, and the pending buyer label', async () => {
		const orders = [
			row({}),
			row({ id: 'o2', reference: 'TD-2', origin: 'direct_link', status: 'pending_payment', buyer: 'Sin datos del comprador todavía', email: '', province: null, paidAt: null }),
			row({ id: 'o3', reference: 'TD-3', origin: 'direct_link', buyerEmailMissing: true, buyer: 'Pedro S.', email: '', province: null }),
			// The option chosen on /sorteo (odd/tasks/checkout-insights.md S1).
			row({ id: 'o4', reference: 'TD-4', origin: 'raffle_picker', status: 'pending_payment', buyer: 'Sin datos del comprador todavía', email: '', province: null, paidAt: null })
		];
		const { data } = await list('?status=todos', { orders, total: 4 });
		const html = page(data);
		expect(html).toMatch(/<th scope="col"[^>]*>Origen<\/th>/);
		const shown = cells(html);
		expect(shown.map((cells) => cells[2])).toEqual(['Carrito', 'Enlace directo', 'Enlace directo', 'Selección de chances']);
		expect(shown[1]![1]).toBe('Sin datos del comprador todavía');
		// No dangling separator without an email or a province; a paid one without email says so.
		expect(shown[0]![1]).toBe('Juana P. ju***@example.com · Córdoba');
		expect(shown[2]![1]).toBe('Pedro S. Sin email');
	});
});

// odd/tasks/direct-raffle-checkout.md S12: staff who see buyer data search by DNI, CUIT or CUIL too.
// odd/tasks/order-buyer-data.md S2: every admin searches by the Mercado Pago operation number.
describe('orders search help (S12, order-buyer-data S2)', () => {
	const label = (html: string) => /<label for="q">([^<]*)<\/label>/.exec(html)?.[1];
	const placeholder = (html: string) => /<input id="q"[^>]*placeholder="([^"]*)"/.exec(html)?.[1];

	it('names the document for staff with orders.pii, and only the receipt for the rest', async () => {
		const { data } = await list('');
		const withPii = render(OrdersPage, { props: { data: { ...data, session: { ...session, permissions: ['orders.view', 'orders.pii'] } } } as never }).body;
		expect(label(withPii)).toBe('Comprobante, N.º de operación, nombre, email o DNI/CUIT/CUIL');
		expect(placeholder(withPii)).toBe('Comprobante, Ana Pérez, ana@… o 30.123.456');
		const without = page(data);
		expect(label(without)).toBe('Comprobante o N.º de operación');
		expect(placeholder(without)).toBe('Comprobante o N.º de operación');
	});
});

// odd/tasks/order-buyer-data.md S4: deleting an expired order lands on the list with a notice.
describe('orders list after a deletion (S4)', () => {
	it('says which order was deleted', async () => {
		const { data } = await list('?status=expired&eliminado=TD-ABC123');
		expect(data).toMatchObject({ deleted: 'TD-ABC123' });
		// A closable success notice (owner-feedback-2026-11-29 S3), with room before the count below.
		const html = page(data).replace(/<!--[\s\S]*?-->/g, '');
		expect(html).toMatch(/<div class="notice ok dismissible list-notice" role="status"><div class="notice-message">Pedido TD-ABC123 eliminado\.<\/div>/);
		expect(html).toMatch(/<button type="button" class="notice-close" aria-label="Cerrar aviso">/);
	});

	it('ignores anything that is not a reference, and shows no notice without one', async () => {
		const { data } = await list('?eliminado=<b>x</b>');
		expect(data).toMatchObject({ deleted: null });
		expect(page(data)).not.toContain('eliminado.');
		expect((await list('')).data).toMatchObject({ deleted: null });
	});
});

// odd/tasks/owner-feedback-2026-11-29.md S2: the list remembers its last filters and page in a cookie on
// /admin/pedidos and restores them whenever it opens without any; «Limpiar» forgets them.
describe('the orders list remembers its filters (owner-feedback-2026-11-29 S2)', () => {
	const COOKIE = 'sortea_orders_list';
	const options = { path: '/admin/pedidos', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 60 * 60 * 8 };
	const redirected = async (search: string, cookies: ReturnType<typeof jar>) => {
		api.mockResolvedValue({ ok: true, status: 200, data: { orders: [], page: 1, pageSize: 25, total: 0 } });
		try {
			await load({ url: new URL(`https://demo.localhost/admin/pedidos${search}`), cookies } as never);
		} catch (thrown) {
			return thrown as { status: number; location: string };
		}
		return null;
	};

	it('saves the filters and page of a filtered list, and only them', async () => {
		const cookies = jar();
		await list('?status=todos&q=%20Ana%20&from=01/11/2026&to=28/11/2026&page=2&x=1', {}, cookies);
		expect(cookies.set).toHaveBeenCalledTimes(1);
		expect(cookies.set).toHaveBeenCalledWith(COOKIE, 'status=todos&q=Ana&from=01%2F11%2F2026&to=28%2F11%2F2026&page=2', options);
	});

	it('opens the remembered list when it is opened without filters', async () => {
		const cookies = jar({ [COOKIE]: 'status=expired&q=TD&page=2' });
		expect(await redirected('', cookies)).toMatchObject({ status: 303, location: '/admin/pedidos?status=expired&q=TD&page=2' });
		expect(api).not.toHaveBeenCalled();
	});

	it('shows the default list without a remembered one, and saves nothing', async () => {
		const cookies = jar();
		const { query } = await list('', {}, cookies);
		expect(query.get('status')).toBe('paid');
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it('«Limpiar» forgets the filters and opens the default list, which then restores nothing', async () => {
		const cookies = jar({ [COOKIE]: 'status=expired' });
		expect(await redirected('?limpiar=1', cookies)).toMatchObject({ status: 303, location: '/admin/pedidos' });
		expect(cookies.delete).toHaveBeenCalledWith(COOKIE, { path: '/admin/pedidos' });
		expect(api).not.toHaveBeenCalled();
		const { query, data } = await list('', {}, cookies);
		expect(query.get('status')).toBe('paid');
		expect(data.filters.status).toBe('paid');
		expect(cookies.set).not.toHaveBeenCalled();
	});

	it('keeps only the list filters of a forged cookie, always under /admin/pedidos', async () => {
		for (const [value, location] of [
			['q=Ana&next=https://evil.example&eliminado=TD-1', '/admin/pedidos?q=Ana'],
			['status=todos&page=//evil.example', '/admin/pedidos?status=todos&page=%2F%2Fevil.example'],
			['q=a%0D%0ASet-Cookie:x=1', '/admin/pedidos?q=a%0D%0ASet-Cookie%3Ax%3D1']
		] as const) {
			expect(await redirected('', jar({ [COOKIE]: value })), value).toMatchObject({ status: 303, location });
		}
		// Nothing of the list in it: the default list, as if there were no cookie.
		const cookies = jar({ [COOKIE]: 'next=//evil.example' });
		expect(await redirected('', cookies)).toBeNull();
		expect(api).toHaveBeenCalledTimes(1);
	});

	it('shows a deletion notice once and keeps the filters', async () => {
		const cookies = jar({ [COOKIE]: 'status=todos' });
		const { data } = await list('?status=expired&eliminado=TD-ABC123', {}, cookies);
		expect(page(data)).toContain('Pedido TD-ABC123 eliminado.');
		expect(cookies.values[COOKIE]).toBe('status=expired');
		// Deleted from the default list: the notice shows there, without restoring another list.
		const plain = jar({ [COOKIE]: 'status=expired' });
		expect(await redirected('?eliminado=TD-ABC123', plain)).toBeNull();
		// Once the address dropped the notice, the list opens with the remembered filters.
		expect(await redirected('', cookies)).toMatchObject({ status: 303, location: '/admin/pedidos?status=expired' });
	});
});

// odd/tasks/owner-feedback-2026-11-27.md S1: the owner deletes an expired order from its row, after an
// inline confirmation; the API decides and says why not.
describe('"Eliminar" in the orders list (owner-feedback-2026-11-27 S1)', () => {
	const id = '11111111-1111-4111-8111-111111111111';
	const row = (extra: Record<string, unknown>) => ({
		id,
		reference: 'TD-ABC123',
		status: 'expired',
		totalMinor: 550_000,
		currency: 'ARS',
		deliveryMethod: 'digital',
		buyer: 'Juana P.',
		email: '',
		province: null,
		createdAt: '2026-11-26T12:00:00Z',
		paidAt: null,
		origin: 'direct_link',
		buyerEmailMissing: false,
		...extra
	});
	const owner = { ...session, permissions: ['orders.view', 'orders.pii', 'orders.manage'] };
	const render_ = (data: Awaited<ReturnType<typeof list>>['data'], options: { permissions?: string[]; form?: Record<string, unknown> | null } = {}) =>
		render(OrdersPage, { props: { data: { ...data, session: { ...session, permissions: options.permissions ?? owner.permissions } }, form: options.form ?? null } as never }).body;
	const rows = (html: string) => [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].slice(1).map((match) => match[1]!);
	const lastCell = (html: string) => [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].at(-1)![1]!;
	const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

	function fakeEvent(form: Record<string, string>, search = '?status=expired&q=TD&/deleteOrder') {
		return {
			url: new URL(`https://demo.localhost/admin/pedidos${search}`),
			cookies: {},
			request: new Request(`https://demo.localhost/admin/pedidos${search}`, { method: 'POST', body: new URLSearchParams(form) })
		} as never;
	}

	it('adds the "Acciones" column only with orders.manage', async () => {
		const { data } = await list('?status=expired', { orders: [row({ deletable: true })], total: 1 });
		expect(render_(data)).toMatch(/<th scope="col"[^>]*>Acciones<\/th>/);
		const without = render_(data, { permissions: ['orders.view', 'orders.pii'] });
		expect(without).not.toContain('Acciones');
		expect(without).not.toContain('deleteOrder');
		expect(without).not.toContain('>Eliminar<');
	});

	it('offers "Eliminar" on a deletable row, posting to the list with the same filters, and keeps the rest quiet', async () => {
		const orders = [
			row({ deletable: true }),
			row({ id: '22222222-2222-4222-8222-222222222222', reference: 'TD-KEEP01', deletable: false, deletionReason: 'Tiene consentimientos firmados: queda como registro.' }),
			row({ id: '33333333-3333-4333-8333-333333333333', reference: 'TD-PAID01', status: 'paid', deletable: false })
		];
		const { data } = await list('?status=expired&q=TD', { orders, total: 3 });
		const [deletable, kept, paid] = rows(render_(data)).map(lastCell);
		expect(deletable).toMatch(/<form method="POST" action="\?status=expired&amp;q=TD&amp;\/deleteOrder"/);
		expect(deletable).toContain(`<input type="hidden" name="id" value="${id}"`);
		expect(deletable).toMatch(/<button class="button[^"]*danger[^"]*"[^>]*>Eliminar<\/button>/);
		// Not yet confirmed: the first tap only asks.
		expect(deletable).not.toContain('name="confirm"');
		expect(kept).not.toContain('<form');
		expect(kept).toContain('title="Tiene consentimientos firmados: queda como registro."');
		expect(text(paid!)).toBe('');
	});

	it('asks in the row before deleting: "Sí, eliminar" posts confirm=yes, "Cancelar" goes back to the same list', async () => {
		const { data } = await list('?status=expired&q=TD', { orders: [row({ deletable: true })], total: 1 });
		const cell = lastCell(rows(render_(data, { form: { action: 'deleteOrder', confirm: true, id } }))[0]!);
		expect(text(cell)).toContain('¿Eliminar TD-ABC123? No se puede deshacer.');
		expect(cell).toContain('<input type="hidden" name="confirm" value="yes"');
		expect(cell).toContain(`<input type="hidden" name="id" value="${id}"`);
		expect(cell).toMatch(/<button class="button[^"]*danger[^"]*"[^>]*>Sí, eliminar<\/button>/);
		expect(cell).toMatch(/<a class="button[^"]*" href="\?status=expired&amp;q=TD"[^>]*>Cancelar<\/a>/);
	});

	it('the first post only asks for confirmation, without calling the API', async () => {
		expect(await actions.deleteOrder(fakeEvent({ id }))).toEqual({ action: 'deleteOrder', confirm: true, id });
		expect(api).not.toHaveBeenCalled();
	});

	it('the confirmed post deletes the order by id and reloads the list with its filters and the notice', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: { deleted: true, reference: 'TD-ABC123' } });
		await expect(actions.deleteOrder(fakeEvent({ id, confirm: 'yes' }))).rejects.toMatchObject({ status: 303, location: '/admin/pedidos?status=expired&q=TD&eliminado=TD-ABC123' });
		expect(api).toHaveBeenCalledTimes(1);
		const [, path, options] = api.mock.calls[0]!;
		expect(path).toBe(`/admin/orders/${id}`);
		expect(options).toMatchObject({ method: 'DELETE' });
	});

	it('refuses an id that is not an order id without calling the API', async () => {
		const result = (await actions.deleteOrder(fakeEvent({ id: '../campaigns', confirm: 'yes' }))) as { status: number };
		expect(result).toMatchObject({ status: 400 });
		expect(api).not.toHaveBeenCalled();
	});

	it("reports the API's refusal and deletes nothing", async () => {
		const message = 'Mercado Pago tiene un intento de pago de este pedido: queda como registro.';
		api.mockResolvedValue({ ok: false, status: 409, code: 'order_not_deletable', message });
		const result = (await actions.deleteOrder(fakeEvent({ id, confirm: 'yes' }))) as { status: number; data: unknown };
		expect(result).toMatchObject({ status: 409, data: { action: 'deleteOrder', ok: false, id, message } });
		const { data } = await list('?status=expired', { orders: [row({ deletable: true })], total: 1 });
		const html = render_(data, { form: { action: 'deleteOrder', ok: false, id, message } });
		expect(html).toContain(`<p class="notice error" role="alert">${message}</p>`);
		expect(html).not.toContain('eliminado.');
	});
});
