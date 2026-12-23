import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import OrderPage from './+page.svelte';

// Owner feedback 2026-11-11b, S9: the back-office order names the campaign of its coupons.

const text = (html: string) =>
	html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const order = {
	id: 'o1',
	reference: 'TD-1',
	status: 'paid',
	currency: 'ARS',
	subtotalMinor: 100,
	deliveryFeeMinor: 0,
	totalMinor: 100,
	deliveryMethod: 'digital',
	createdAt: '2026-10-25T15:00:00Z',
	paidAt: '2026-10-25T15:01:00Z',
	piiVisible: false,
	buyer: { firstName: 'Juana', lastName: 'P.', email: 'ju***@example.com', phone: null, province: null, city: null, document: null, address: null },
	items: [],
	payments: [],
	entries: [
		{ number: 0, status: 'eligible' },
		{ number: 1, status: 'eligible' }
	],
	entryDigits: 4,
	campaignTitle: 'Moto 0 km',
	consents: []
};

describe('admin order coupons (S9)', () => {
	it('shows the coupon numbers with their campaign', () => {
		const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view'] };
		const shown = text(render(OrderPage, { props: { data: { order, session }, form: null } as never }).body);
		expect(shown).toContain('Cupones de Moto 0 km (2): N.º 0000, N.º 0001');
	});
});

// Owner feedback 2026-11-14 S3: no withdrawal of the winner publicity consent; a decision stored before stays readable.
describe('admin order consents (S3)', () => {
	it('lists an old winner publicity decision as no longer applied, and offers no withdrawal', () => {
		const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view'] };
		const old = {
			...order,
			piiVisible: true,
			consents: [{ purpose: 'winner_publicity', granted: true, policyVersion: 'p1', recordedAt: '2026-10-25T15:00:00Z' }],
			winnerPublicity: { publishable: true, withdrawable: true, withdrawnAt: null }
		};
		const html = render(OrderPage, { props: { data: { order: old, session }, form: null } as never }).body;
		expect(text(html)).toContain('Publicar identidad si gana (registro anterior, ya no se aplica) Otorgado');
		expect(html).not.toContain('withdrawPublicity');
		expect(text(html)).not.toMatch(/Retirar autorización|se publican nombre, ciudad y chances|no se publica su identidad/);
	});
});

// odd/tasks/direct-raffle-checkout.md S6, S7: the order says where it came from; a paid direct-link
// order Mercado Pago gave no email for says nothing was sent, and one waiting has no buyer yet.
describe('admin order origin and missing email (S6, S7)', () => {
	const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view'] };
	const shown = (extra: Record<string, unknown>) => text(render(OrderPage, { props: { data: { order: { ...order, ...extra }, session }, form: null } as never }).body);

	it('shows the origin of a cart order without a missing email note', () => {
		const page = shown({ origin: 'cart', buyerEmailMissing: false });
		expect(page).toContain('Origen Carrito');
		expect(page).not.toContain('Sin email');
	});

	it('says a paid direct-link order had no email to send the purchase to', () => {
		const page = shown({ origin: 'direct_link', buyerEmailMissing: true, buyer: { ...order.buyer, firstName: 'Pedro', lastName: 'S.', email: '' } });
		expect(page).toContain('Origen Enlace directo');
		expect(page).toContain('Email Sin email Mercado Pago no informó un email: no se envió la compra');
	});

	it('names a direct-link order waiting for its payment by the pending buyer label', () => {
		const page = shown({
			origin: 'direct_link',
			status: 'pending_payment',
			paidAt: null,
			buyer: { firstName: 'Sin datos del comprador todavía', lastName: '', email: '', phone: null, province: null, city: null, document: null, address: null }
		});
		expect(page).toContain('Nombre Sin datos del comprador todavía');
		expect(page).toContain('Email —');
		expect(page).not.toContain('Sin email');
	});

	it('an order from before the origin existed shows as Carrito', () => {
		expect(shown({})).toContain('Origen Carrito');
	});
});

// odd/tasks/direct-raffle-checkout.md S13 (L10): with `orders.pii`, the order shows the same person's
// other purchases read-only, unfolded right there and each linking to its own record, and a total of
// every chance that person holds per campaign, across receipts.
describe("admin order: the buyer's other purchases and all their chances (S13)", () => {
	const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view', 'orders.pii'] };
	const linked = (id: string, reference: string, extra: Record<string, unknown> = {}) => ({
		id,
		reference,
		status: 'paid',
		origin: 'direct_link',
		totalMinor: 550_000,
		currency: 'ARS',
		createdAt: '2026-11-20T15:00:00Z',
		items: [{ name: 'Calcomanía digital', quantity: 1 }],
		entries: [{ number: 7, status: 'eligible' }],
		entryDigits: 4,
		campaignTitle: 'Moto 0 km',
		...extra
	});
	const person = {
		otherOrders: [linked('o2', 'TD-2'), linked('o3', 'TD-3', { status: 'refunded', origin: 'cart', entries: [{ number: 9, status: 'void' }] })],
		otherOrdersTruncated: false,
		chances: [{ campaignId: 'c1', campaignTitle: 'Moto 0 km', entryDigits: 4, count: 3, numbers: [0, 1, 7] }]
	};
	const pageWith = (extra: Record<string, unknown>) => render(OrderPage, { props: { data: { order: { ...order, piiVisible: true, ...extra }, session }, form: null } as never }).body;

	it('totals every chance of the person per campaign', () => {
		const shown = text(pageWith({ person }));
		expect(shown).toContain('Todas sus chances');
		expect(shown).toContain('Moto 0 km: 3 chances: N.º 0000, N.º 0001, N.º 0007');
	});

	it('unfolds each other purchase read-only, with a link to its own record', () => {
		const html = pageWith({ person });
		const shown = text(html);
		expect(shown).toContain('Otras compras de esta persona (2)');
		expect(html).toMatch(/<details[^>]*>[\s\S]*<summary/);
		expect(html).toContain('href="/admin/pedidos/o2"');
		expect(html).toContain('href="/admin/pedidos/o3"');
		expect(shown).toContain('TD-2');
		expect(shown).toContain('Enlace directo');
		expect(shown).toContain('Calcomanía digital × 1');
		expect(shown).toContain('Cupones de Moto 0 km (1): N.º 0007');
		expect(shown).toContain('Cupones de Moto 0 km (1): N.º 0009 (anulada)');
		expect(shown).not.toContain('Se muestran las 50 más recientes');
		expect(html.match(/<form/g) ?? []).toHaveLength(0);
	});

	it('says when only the most recent purchases are listed, and when there are no others', () => {
		expect(text(pageWith({ person: { ...person, otherOrdersTruncated: true } }))).toContain('Se muestran las 50 más recientes');
		const alone = text(pageWith({ person: { ...person, otherOrders: [] } }));
		expect(alone).toContain('No tiene otras compras.');
		expect(alone).toContain('Moto 0 km: 3 chances');
	});

	it('without the person data (no orders.pii) shows nothing of it', () => {
		for (const extra of [{ person: null }, {}]) {
			const shown = text(pageWith({ piiVisible: false, ...extra }));
			expect(shown).not.toContain('Otras compras');
			expect(shown).not.toContain('Todas sus chances');
		}
	});
});

// odd/tasks/direct-raffle-checkout.md S16 (L12): the coupons wrap the same whatever the card width:
// the label is a line of its own and the numbers always start below it, in the order's coupons, in
// "Todas sus chances" and in each unfolded other purchase.
describe('admin order coupons layout (S16)', () => {
	const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view', 'orders.pii'] };
	const other = { id: 'o2', reference: 'TD-2', status: 'paid', origin: 'cart', totalMinor: 100, currency: 'ARS', createdAt: '2026-11-20T15:00:00Z', items: [], entries: [{ number: 31, status: 'eligible' }], entryDigits: 4, campaignTitle: 'Moto 0 km' };
	const person = { otherOrders: [other], otherOrdersTruncated: false, chances: [{ campaignId: 'c1', campaignTitle: 'Moto 0 km', entryDigits: 4, count: 3, numbers: [0, 1, 31] }] };
	const html = () => render(OrderPage, { props: { data: { order: { ...order, piiVisible: true, person }, session }, form: null } as never }).body;
	/** Each label block and the numbers block right after it, as text. */
	const pairs = (page: string) =>
		[...page.matchAll(/<p class="coupons-label[^"]*">((?:(?!<\/p>)[\s\S])*)<\/p>(?:\s|<!--[^>]*-->)*<p class="coupons-numbers[^"]*">((?:(?!<\/p>)[\s\S])*)<\/p>/g)].map(([, label, numbers]) => [text(label!), text(numbers!)]);

	it('puts every coupons label in its own block and the numbers in the block below', () => {
		expect(pairs(html())).toEqual([
			['Cupones de Moto 0 km (2):', 'N.º 0000, N.º 0001'],
			['Moto 0 km: 3 chances:', 'N.º 0000, N.º 0001, N.º 0031'],
			['Cupones de Moto 0 km (1):', 'N.º 0031']
		]);
	});

	it('without a campaign title the numbers still stand in their own block', () => {
		const page = render(OrderPage, { props: { data: { order: { ...order, campaignTitle: null }, session }, form: null } as never }).body;
		expect(page).not.toContain('coupons-label');
		expect(page).toMatch(/<p class="coupons-numbers[^"]*">N\.º 0000, N\.º 0001<\/p>/);
	});
});

// odd/tasks/direct-raffle-checkout.md S22-S24 (owner, staging test of the order detail).
describe('admin order detail layout and the person rule (S22-S24)', () => {
	const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view', 'orders.pii', 'orders.resend'] };
	const longEmail = 'test_user_1640216322475314646@testuser.com';
	const pageWith = (extra: Record<string, unknown>) =>
		render(OrderPage, { props: { data: { order: { ...order, piiVisible: true, resendable: true, ...extra }, session }, form: null } as never }).body;

	it('the current email of "Reenviar la compra" may break anywhere, so a long one stays inside its card (S22)', () => {
		const html = pageWith({ buyer: { ...order.buyer, email: longEmail } });
		expect(html).toMatch(new RegExp(`<p class="small current-email[^"]*">Email actual: <strong[^>]*>${longEmail}</strong></p>`));
	});

	it('each consent row keeps its chip apart from the label, so the chip keeps its size when the label wraps (S23)', () => {
		const consents = [
			{ purpose: 'terms', granted: true, policyVersion: 't1', recordedAt: '2026-10-25T15:00:00Z' },
			{ purpose: 'marketing_email', granted: false, policyVersion: 'p1', recordedAt: '2026-10-25T15:00:00Z' }
		];
		const html = pageWith({ consents });
		const rows = [...html.matchAll(/<li class="consent[^"]*">([\s\S]*?)<\/li>/g)].map((match) => match[1]!);
		expect(rows).toHaveLength(2);
		for (const row of rows) expect(row).toMatch(/<span class="chip [^"]*">(Otorgado|No otorgado)<\/span>$/);
	});

	it('says that the same person means the same document, never the same email (S24)', () => {
		const person = { otherOrders: [], otherOrdersTruncated: false, chances: [] };
		const shown = text(pageWith({ person }));
		expect(shown).toContain(
			'Otras compras de esta persona (0) Son las compras con el mismo documento: el DNI de la persona, aunque llegue como CUIT o CUIL. Un mismo email con otro documento se cuenta como otra persona: el email lo escribe quien compra y una familia puede compartirlo.'
		);
		expect(pageWith({ person })).toMatch(/<p class="person-rule[^"]*"><svg[^>]*aria-hidden="true"/);
	});
});

// odd/tasks/order-buyer-data.md S1, S2: the name says where it came from when Mercado Pago gave it, and each
// payment shows its Mercado Pago operation number, to find the payment in the account's activity.
describe('admin order: name source and operation number (order-buyer-data S1, S2)', () => {
	const session = { organization: { timezone: 'America/Argentina/Buenos_Aires' }, permissions: ['orders.view'] };
	const render_ = (extra: Record<string, unknown>) => render(OrderPage, { props: { data: { order: { ...order, ...extra }, session }, form: null } as never }).body;
	const payment = { providerPaymentId: 'ORDTST01ABC', status: 'approved', statusDetail: 'accredited', amountMinor: 100, approvedAt: null, updatedAt: '2026-10-25T15:01:00Z' };

	it('marks a name taken from the card holder, one from the payer, and one set by hand; a cart name has no mark', () => {
		const named = (nameSource: string | undefined) => text(render_({ origin: 'direct_link', buyer: { ...order.buyer, firstName: 'JUANA GOMEZ', lastName: '', nameSource } }));
		expect(named('card')).toContain('Nombre JUANA GOMEZ (según la tarjeta)');
		expect(named('payer')).toContain('Nombre JUANA GOMEZ (según Mercado Pago)');
		expect(named('manual')).toContain('Nombre JUANA GOMEZ (cargado a mano)');
		expect(named(undefined)).toMatch(/Nombre JUANA GOMEZ Documento/);
	});

	it('shows the operation number of each payment as a value that selects whole, and nothing when it is unknown', () => {
		const html = render_({ payments: [{ ...payment, operationId: '183961436800' }] });
		expect(text(html)).toContain('N.º de operación de Mercado Pago 183961436800');
		expect(html).toMatch(/<code class="operation[^"]*"[^>]*>183961436800<\/code>/);
		expect(text(render_({ payments: [{ ...payment, operationId: null }] }))).not.toContain('N.º de operación');
	});

	// Owner request 2026-11-27: one tap copies the number to search it in the Mercado Pago account.
	it('offers a copy button next to the operation number, with an accessible name and a status for the result', () => {
		const html = render_({ payments: [{ ...payment, operationId: '183961436800' }] });
		const button = /<button[^>]*class="copy[^"]*"[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0] ?? '';
		expect(button).toContain('type="button"');
		expect(button).toContain('aria-label="Copiar el número de operación 183961436800"');
		expect(button).toMatch(/<svg[^>]*aria-hidden="true"/);
		expect(html).toMatch(/<span[^>]*role="status"[^>]*>/);
		expect(render_({ payments: [{ ...payment, operationId: null }] })).not.toContain('class="copy');
	});
});
