import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backHref, isPlainClick, isSameList, listQuery, orderAction, orderHref, withoutNotice } from './list-return.js';

// odd/tasks/hotfix-2026-11-28.md S2: going back from an order returns to the list it was opened from,
// with the same filters and page; the back target is always the orders list, never another address.
const api = vi.fn();
vi.mock('#lib/server/admin-session.js', () => ({ adminToken: async () => 'token' }));
vi.mock('#lib/server/api.js', () => ({ api: (...args: unknown[]) => api(...args) }));

const list = await import('./+page.server');
const OrdersPage = (await import('./+page.svelte')).default;

const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view'] };
const id = '11111111-1111-4111-8111-111111111111';
/** The browser's cookies: the list remembers its filters (owner-feedback-2026-11-29 S2). */
const cookies = () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() });

beforeEach(() => api.mockReset());

describe('the list query a back link keeps (S2)', () => {
	it('keeps only the list filters and page, in their order, trimmed', () => {
		expect(listQuery(new URLSearchParams('page=3&status=todos&q=%20Ana%20&eliminado=TD-1&x=1'))).toBe('status=todos&q=Ana&page=3');
		expect(listQuery(new URLSearchParams(''))).toBe('');
		expect(listQuery(new URLSearchParams('from=2026-11-01&to=2026-11-28'))).toBe('from=2026-11-01&to=2026-11-28');
	});

	it('drops a value longer than 100 characters', () => {
		expect(listQuery(new URLSearchParams(`q=${'a'.repeat(101)}&page=2`))).toBe('page=2');
	});

	it('links an order carrying the list query, and plainly without one', () => {
		expect(orderHref(id, 'status=todos&page=3')).toBe(`/admin/pedidos/${id}?volver=status%3Dtodos%26page%3D3`);
		expect(orderHref(id, '')).toBe(`/admin/pedidos/${id}`);
	});

	it('posts the detail\'s forms to themselves keeping the list query', () => {
		expect(orderAction('buyerName', 'status=todos&page=3')).toBe('?volver=status%3Dtodos%26page%3D3&/buyerName');
		expect(orderAction('resend', '')).toBe('?/resend');
	});
});

describe('the back target is always the orders list (S2)', () => {
	it('returns to the list with its filters and page', () => {
		expect(backHref('status=todos&q=Ana&page=3')).toBe('/admin/pedidos?status=todos&q=Ana&page=3');
		expect(backHref(decodeURIComponent('status%3Dexpired%26page%3D2'))).toBe('/admin/pedidos?status=expired&page=2');
	});

	it('defaults to the list without a target', () => {
		expect(backHref(null)).toBe('/admin/pedidos');
		expect(backHref('')).toBe('/admin/pedidos');
	});

	it('never becomes another address: anything but the list filters is dropped', () => {
		for (const target of ['https://evil.example/', '//evil.example', '/admin/configuracion', 'javascript:alert(1)', '\\\\evil.example', 'next=https://evil.example']) {
			expect(backHref(target), target).toBe('/admin/pedidos');
		}
		// A value is only ever a query value: it cannot change the path.
		expect(backHref('q=//evil.example/x?y#z')).toBe('/admin/pedidos?q=%2F%2Fevil.example%2Fx%3Fy%23z');
		expect(backHref('status=paid&redirect=https://evil.example')).toBe('/admin/pedidos?status=paid');
	});

	it('knows when the previous page is that same list, so browser history can take the owner back to it', () => {
		const back = backHref('status=todos&page=3');
		expect(isSameList(new URL('https://demo.localhost/admin/pedidos?page=3&status=todos'), back)).toBe(true);
		expect(isSameList(new URL('https://demo.localhost/admin/pedidos?status=todos&page=3&eliminado=TD-1'), back)).toBe(true);
		expect(isSameList(new URL('https://demo.localhost/admin/pedidos?status=todos&page=2'), back)).toBe(false);
		expect(isSameList(new URL('https://demo.localhost/admin'), back)).toBe(false);
		expect(isSameList(null, back)).toBe(false);
	});
});

describe('the list links each order with its own query (S2)', () => {
	async function listed(search: string) {
		api.mockResolvedValue({ ok: true, status: 200, data: { orders: [{ id, reference: 'TD-1', status: 'paid', totalMinor: 100, currency: 'ARS', deliveryMethod: 'digital', buyer: 'Ana', email: '', province: null, createdAt: '2026-11-28T12:00:00Z', paidAt: null, origin: 'cart', buyerEmailMissing: false }], page: 3, pageSize: 25, total: 80 } });
		const event = { url: new URL(`https://demo.localhost/admin/pedidos${search}`), cookies: cookies() } as never;
		const data = (await list.load(event)) as Record<string, unknown>;
		return { data, html: render(OrdersPage, { props: { data: { ...data, session }, form: null } as never }).body };
	}

	it('carries the filters and page of the address into the order link', async () => {
		const { data, html } = await listed('?status=todos&q=Ana&page=3&eliminado=TD-9');
		expect(data.listQuery).toBe('status=todos&q=Ana&page=3');
		expect(html).toContain(`href="/admin/pedidos/${id}?volver=status%3Dtodos%26q%3DAna%26page%3D3">TD-1</a>`);
	});

	it('links plainly from the default list', async () => {
		const { html } = await listed('');
		expect(html).toContain(`href="/admin/pedidos/${id}">TD-1</a>`);
	});
});

// odd/tasks/cleanup-2026-11-28.md S1: only a plain click on "Volver a pedidos" goes back in history; with a
// modifier key or another button the browser opens the link as usual (a new tab, a new window, a download).
describe('a plain click is the only one "Volver a pedidos" takes over (cleanup S1)', () => {
	const click = (fields: Partial<MouseEvent> = {}) => ({ button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...fields });

	it('takes over a plain primary click', () => {
		expect(isPlainClick(click())).toBe(true);
	});

	it('leaves Ctrl, Cmd, Shift and Alt clicks, the middle and other buttons, and a handled click to the browser', () => {
		for (const fields of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { button: 2 }, { defaultPrevented: true }]) {
			expect(isPlainClick(click(fields)), JSON.stringify(fields)).toBe(false);
		}
	});
});

// odd/tasks/cleanup-2026-11-28.md S2: the deletion notice shows once; the list then drops `eliminado` from its
// address, so coming back to it from an order does not show it again.
describe('the deletion notice shows once (cleanup S2)', () => {
	it('the address without the notice keeps the filters and page', () => {
		expect(withoutNotice(new URL('https://demo.localhost/admin/pedidos?status=todos&eliminado=TD-1&page=3'))?.href).toBe('https://demo.localhost/admin/pedidos?status=todos&page=3');
		expect(withoutNotice(new URL('https://demo.localhost/admin/pedidos?eliminado=TD-1'))?.href).toBe('https://demo.localhost/admin/pedidos');
	});

	it('an address without a notice needs no change', () => {
		expect(withoutNotice(new URL('https://demo.localhost/admin/pedidos?status=todos&page=3'))).toBeNull();
		expect(withoutNotice(new URL('https://demo.localhost/admin/pedidos'))).toBeNull();
	});

	it('shows the notice while the order links never carry it', async () => {
		api.mockResolvedValue({ ok: true, status: 200, data: { orders: [{ id, reference: 'TD-1', status: 'expired', totalMinor: 100, currency: 'ARS', deliveryMethod: 'digital', buyer: 'Ana', email: '', province: null, createdAt: '2026-11-28T12:00:00Z', paidAt: null, origin: 'cart', buyerEmailMissing: false }], page: 1, pageSize: 25, total: 1 } });
		const event = { url: new URL('https://demo.localhost/admin/pedidos?status=todos&eliminado=TD-9'), cookies: cookies() } as never;
		const data = (await list.load(event)) as Record<string, unknown>;
		const html = render(OrdersPage, { props: { data: { ...data, session }, form: null } as never }).body;
		expect(html).toContain('Pedido TD-9 eliminado.');
		expect(html).toContain(`href="/admin/pedidos/${id}?volver=status%3Dtodos">TD-1</a>`);
		expect(html).not.toContain('eliminado%3D');
	});
});
