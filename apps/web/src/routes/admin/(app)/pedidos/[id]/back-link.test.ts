import { render } from 'svelte/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// odd/tasks/hotfix-2026-11-28.md S2: "Volver a pedidos" returns to the list the order was opened from
// (`?volver=`, only the list's filters and page), and the detail's own links and forms keep it.
const adminApi = vi.fn();
const adminLoad = vi.fn();
vi.mock('#lib/server/admin.js', () => ({
	adminApi: (...args: unknown[]) => adminApi(...args),
	adminLoad: (...args: unknown[]) => adminLoad(...args)
}));

const { actions, load } = await import('./+page.server');
const OrderPage = (await import('./+page.svelte')).default;

const id = '11111111-1111-4111-8111-111111111111';
const order = {
	id,
	reference: 'TD-ABC123',
	status: 'paid',
	origin: 'cart',
	currency: 'ARS',
	subtotalMinor: 100,
	deliveryFeeMinor: 0,
	totalMinor: 100,
	deliveryMethod: 'digital',
	createdAt: '2026-10-25T15:00:00Z',
	paidAt: '2026-10-25T15:01:00Z',
	piiVisible: true,
	hasBuyer: true,
	buyer: { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: null, province: null, city: null, document: null, address: null },
	items: [],
	payments: [],
	entries: [],
	entryDigits: 4,
	campaignTitle: null,
	consents: [],
	resendable: true,
	person: { otherOrders: [{ id: '22222222-2222-4222-8222-222222222222', reference: 'TD-OTHER1', status: 'paid', origin: 'cart', totalMinor: 100, currency: 'ARS', createdAt: '2026-10-25T15:00:00Z', items: [], entries: [], entryDigits: 4, campaignTitle: null }], otherOrdersTruncated: false, chances: [] }
};
const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view', 'orders.pii', 'orders.resend', 'orders.manage'] };

async function loaded(search: string) {
	adminLoad.mockResolvedValue(order);
	return (await load({ params: { id }, url: new URL(`https://demo.localhost/admin/pedidos/${id}${search}`) } as never)) as Record<string, unknown>;
}

const page = (data: Record<string, unknown>, form: Record<string, unknown> | null = null) => render(OrderPage, { props: { data: { ...data, session }, form } as never }).body;

function fakeEvent(action: string, form: Record<string, string>, search: string) {
	return {
		params: { id },
		url: new URL(`https://demo.localhost/admin/pedidos/${id}${search}`),
		request: new Request(`https://demo.localhost/admin/pedidos/${id}${search}`, { method: 'POST', body: new URLSearchParams(form) })
	} as never;
}

beforeEach(() => {
	adminApi.mockReset();
	adminLoad.mockReset();
});

describe('"Volver a pedidos" (S2)', () => {
	it('returns to the list the order was opened from', async () => {
		const data = await loaded('?volver=status%3Dtodos%26q%3DAna%26page%3D3');
		expect(data).toMatchObject({ back: '/admin/pedidos?status=todos&q=Ana&page=3', backQuery: 'status=todos&q=Ana&page=3' });
		expect(page(data)).toContain('href="/admin/pedidos?status=todos&amp;q=Ana&amp;page=3">Volver a pedidos</a>');
	});

	it('goes to the list without a target, and never anywhere else', async () => {
		for (const search of ['', '?volver=', '?volver=https%3A%2F%2Fevil.example%2F', '?volver=%2F%2Fevil.example', '?volver=%2Fadmin%2Fconfiguracion']) {
			const data = await loaded(search);
			expect(data, search).toMatchObject({ back: '/admin/pedidos', backQuery: '' });
			expect(page(data), search).toContain('href="/admin/pedidos">Volver a pedidos</a>');
		}
	});

	it('keeps the list in the forms, the "Cancelar" link and the other purchases of the person', async () => {
		const data = await loaded('?volver=status%3Dexpired%26page%3D2');
		const kept = 'volver=status%3Dexpired%26page%3D2';
		const html = page(data, { action: 'resend', confirm: true, email: '', requestId: 'r1' });
		expect(html).toContain(`action="?${kept}&amp;/resend"`);
		expect(html).toContain(`action="?${kept}&amp;/buyerName"`);
		expect(html).toContain(`href="/admin/pedidos/${id}?${kept}">Cancelar</a>`);
		expect(html).toContain(`href="/admin/pedidos/22222222-2222-4222-8222-222222222222?${kept}">TD-OTHER1</a>`);
	});

	it('a page rendered without a target keeps the plain links', async () => {
		const html = page(await loaded(''));
		expect(html).toContain('action="?/buyerName"');
		expect(html).toContain('href="/admin/pedidos/22222222-2222-4222-8222-222222222222">TD-OTHER1</a>');
	});

	it('the actions land back on the order with the list still to return to', async () => {
		adminApi.mockResolvedValue({ ok: true, status: 200, data: { firstName: 'Juana', lastName: 'Pérez', nameSource: 'manual', contactNameUpdated: false } });
		await expect(actions.buyerName(fakeEvent('buyerName', { firstName: 'Juana', lastName: 'Pérez' }, '?volver=status%3Dexpired%26page%3D2'))).rejects.toMatchObject({
			status: 303,
			location: `/admin/pedidos/${id}?nombre=listo&volver=status%3Dexpired%26page%3D2`
		});
		adminApi.mockResolvedValue({ ok: true, status: 200, data: { to: 'juana@example.com', emailCorrected: false, resendsLeft: 2 } });
		await expect(actions.resend(fakeEvent('resend', { confirm: 'yes', requestId: 'r1' }, '?volver=https%3A%2F%2Fevil.example'))).rejects.toMatchObject({
			status: 303,
			location: `/admin/pedidos/${id}?reenvio=listo`
		});
	});
});
