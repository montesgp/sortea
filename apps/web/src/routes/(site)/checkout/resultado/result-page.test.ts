import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import ResultPage from './+page.svelte';

// Owner feedback 2026-11-08: "Volver a la tienda" in Mercado Pago lands on this page
// without paying. While the order waits, the page must not claim a payment is on its
// way: it says how a paid order and an unpaid one end, and offers a new purchase.
// An unpaid order is never resumed; it expires on its own (ADR 0014 §1).

const text = (html: string) =>
	html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const order = (status: string) => ({
	reference: 'MG-NBAK33CK',
	status,
	totalMinor: 700_000,
	currency: 'ARS',
	email: 'te***@testuser.com',
	items: [{ name: 'Calcomanía Taller Demo', quantity: 1, kind: 'physical', lineTotalMinor: 700_000 }],
	entries: [],
	entryDigits: 4
});

const page = (status: string) => render(ResultPage, { props: { data: { order: order(status), accessCode: 'Y6GZQ6SUXF' } } as never }).body;

describe('checkout result page', () => {
	it('while waiting, explains both outcomes and offers a new purchase instead of resuming the order', () => {
		const html = page('pending_payment');
		const shown = text(html);
		expect(shown).toContain('Estamos esperando la confirmación de Mercado Pago');
		expect(shown).toContain('Si ya pagaste, suele tardar unos segundos y esta página se actualiza sola: no pagues de nuevo.');
		expect(shown).toContain('Si no llegaste a pagar, este pedido vence solo y no se te cobra nada. Podés hacer una compra nueva.');
		expect(shown).not.toContain('no hace falta que pagues de nuevo');
		expect(html).toMatch(/<a class="button[^"]*" href="\/tienda">Volver a la tienda<\/a>/);
	});

	it('says the chances the purchase gives while it waits and once paid, highlighted (console polish 2026-11-11, S7)', () => {
		const render_ = (status: string, extra: Record<string, unknown>) =>
			render(ResultPage, { props: { data: { order: { ...order(status), ...extra }, accessCode: 'Y6GZQ6SUXF' } } as never }).body;
		const waiting = render_('pending_payment', { chances: { count: 6, campaign: 'Moto 0 km' } });
		expect(waiting).toContain('chances-badge');
		expect(text(waiting)).toContain('+6 chances para Moto 0 km');
		const paid = render_('paid', { chances: { count: 2, campaign: 'Moto 0 km' }, entries: [7, 8] });
		expect(text(paid)).toContain('+2 chances para Moto 0 km');
		expect(text(paid)).toContain('Tus chances (2): N.º 0007, N.º 0008');
		expect(render_('expired', { chances: null })).not.toContain('chances-badge');
	});

	// odd/tasks/direct-raffle-checkout.md S18: the opening mark is part of the heading's text, in line with it.
	it('the paid heading keeps its opening ¡ in line with the text, not hanging outside it (S18)', () => {
		const html = page('paid');
		const heading = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)![1]!;
		expect(heading.replace(/<[^>]+>/g, '')).toBe('¡Listo! Tu compra está confirmada');
		expect(html).not.toContain('hanging-punctuation');
		expect(heading).toMatch(/^<span class="mark[^"]*">¡<\/span>Listo!/);
	});

	// S19: the screenshot is suggested first, set apart from the rest of the hint.
	it('suggests a screenshot of the page, highlighted apart from the rest of the hint (S19)', () => {
		const html = page('paid');
		expect(html).toMatch(/<p class="save-hint[^"]*"><strong[^>]*>Sacale una captura a esta pantalla\.<\/strong> /);
		expect(text(html)).toContain(
			'Sacale una captura a esta pantalla. También podés guardar el comprobante y el código: con ellos ves esta compra desde Consultar sin recibir un email.'
		);
		expect(text(html)).not.toContain('Guardá el comprobante y el código');
	});

	it('a paid order offers "Copiar resumen" (owner feedback 2026-11-11b, S1)', () => {
		const html = render(ResultPage, { props: { data: { order: { ...order('paid'), entries: [7, 8], chances: { count: 2, campaign: 'Moto 0 km' } }, accessCode: 'Y6GZQ6SUXF' } } as never }).body;
		expect(html).toMatch(/<button[^>]*type="button"[^>]*>Copiar resumen<\/button>/);
		expect(html).toMatch(/role="status"/);
		expect(text(page('pending_payment'))).not.toContain('Copiar resumen');
	});

	it('an expired order says the payment was not confirmed in time and how to reach the site (S7)', () => {
		const site = { organization: { name: 'Taller Demo', timezone: 'America/Argentina/Buenos_Aires' }, contact: { whatsapp: '+54 9 11 2345-6789', email: 'hola@tallerdemo.test' } };
		const html = render(ResultPage, { props: { data: { order: order('expired'), accessCode: 'Y6GZQ6SUXF', site } } as never }).body;
		const shown = text(html);
		expect(shown).toContain('El pago no se confirmó a tiempo');
		expect(shown).toContain('Este pedido venció sin que nos llegara la confirmación de Mercado Pago.');
		expect(shown).toContain('Si Mercado Pago te cobró, no compres de nuevo: escribinos con el comprobante MG-NBAK33CK y lo revisamos.');
		expect(html).toContain('href="https://wa.me/5491123456789?text=');
		expect(html).toContain('href="mailto:hola@tallerdemo.test');
		expect(shown).toContain('Si no llegaste a pagar, no se te cobró nada. Podés hacer una compra nueva.');
		expect(shown).not.toContain('No encontramos');
	});

	it('an expired order without contact channels points to the site contact without a broken link', () => {
		const site = { organization: { name: 'Taller Demo', timezone: 'America/Argentina/Buenos_Aires' }, contact: {} };
		const html = render(ResultPage, { props: { data: { order: order('expired'), accessCode: 'Y6GZQ6SUXF', site } } as never }).body;
		expect(text(html)).toContain('Escribinos por los canales de contacto de este sitio.');
		expect(html).not.toContain('wa.me');
		expect(html).not.toContain('mailto:');
	});

	it('when the browser holds the order but its status cannot be read now, it says so instead of "No encontramos" (S7)', () => {
		const html = render(ResultPage, { props: { data: { order: null, accessCode: 'Y6GZQ6SUXF', reference: 'MG-NBAK33CK', unavailable: true } } as never }).body;
		const shown = text(html);
		expect(shown).toContain('No pudimos consultar el estado de tu compra ahora');
		expect(shown).toContain('MG-NBAK33CK');
		expect(shown).toContain('Si ya pagaste, no pagues de nuevo');
		// The site's own link says so (`consulta`), so opening it is not counted as a return from Mercado Pago (checkout-insights S2).
		expect(html).toContain('href="/checkout/resultado?ref=MG-NBAK33CK&amp;consulta=1"');
		expect(shown).not.toContain('No encontramos');
	});

	it('keeps "No encontramos tu compra en este navegador" only when the browser has no order', () => {
		const shown = text(render(ResultPage, { props: { data: { order: null, accessCode: null } } as never }).body);
		expect(shown).toContain('No encontramos tu compra en este navegador');
	});

	// odd/tasks/direct-raffle-checkout.md S4, S6: a direct-link order lands here like a cart's; when
	// Mercado Pago gave no email nothing was sent, so the page never claims an email went out.
	it('a paid direct-link order without an email shows its purchase data and chances, without an email line', () => {
		const paid = { ...order('paid'), email: null, items: [{ name: 'Calcomanía digital', quantity: 1, kind: 'digital', lineTotalMinor: 550_000 }], totalMinor: 550_000, entries: [12], chances: { count: 1, campaign: 'Moto 0 km' } };
		const html = render(ResultPage, { props: { data: { order: paid, accessCode: 'Y6GZQ6SUXF', reference: 'MG-NBAK33CK', unavailable: false } } as never }).body;
		const shown = text(html);
		expect(shown).toContain('Tu compra está confirmada');
		expect(shown).not.toContain('Te enviamos');
		expect(shown).not.toContain('null');
		expect(shown).toContain('MG-NBAK33CK');
		expect(shown).toContain('Y6GZQ6SUXF');
		expect(shown).toContain('+1 chance para Moto 0 km');
		expect(shown).toContain('Tus chances (1): N.º 0012');
		expect(html).toMatch(/<button[^>]*type="button"[^>]*>Copiar resumen<\/button>/);
		// With an email, the line stays as it is.
		expect(text(page('paid'))).toContain('Te enviamos el comprobante y los enlaces de descarga a te***@testuser.com.');
	});

	it('a direct-link order waiting for its payment shows like a cart order', () => {
		const html = render(ResultPage, { props: { data: { order: { ...order('pending_payment'), email: null }, accessCode: 'Y6GZQ6SUXF' } } as never }).body;
		expect(text(html)).toContain('Estamos esperando la confirmación de Mercado Pago');
		expect(text(html)).not.toContain('null');
	});

	it('a paid order offers no new purchase', () => {
		const shown = text(page('paid'));
		expect(shown).toContain('Tu compra está confirmada');
		expect(shown).not.toContain('Volver a la tienda');
		expect(shown).not.toContain('Si no llegaste a pagar');
	});
	// odd/tasks/hotfix-2026-12-20.md S3: a paid order with chances offers its ticket, the email's PNG, to save on the phone.
	describe('the ticket of a paid order with chances (S3)', () => {
		const paid = (extra: Record<string, unknown> = {}) =>
			render(ResultPage, { props: { data: { order: { ...order('paid'), entries: [7, 8], chances: { count: 2, campaign: 'Moto 0 km' }, ...extra }, accessCode: 'Y6GZQ6SUXF', reference: 'MG-NBAK33CK' } } as never }).body;
		const block = (html: string) => /<section class="ticket[^"]*"[\s\S]*?<\/section>/.exec(html)?.[0] ?? null;
		const href = '/checkout/resultado/ticket?ref=MG-NBAK33CK';

		it('shows the ticket and a download link with the hand, right after the heading and the email line', () => {
			const html = paid();
			const ticket = block(html)!;
			expect(ticket).not.toBeNull();
			const shown = text(ticket);
			expect(shown).toContain('Ya tenés todo en tu email.');
			expect(shown).toContain('Tu ticket tiene tus chances, para que las revises el día del sorteo.');
			const link = /<a[^>]*>[\s\S]*?<\/a>/.exec(ticket)![0];
			expect(link).toContain(`href="${href.replace('&', '&amp;')}"`);
			expect(link).toMatch(/ download(="[^"]*")?[\s>]/);
			expect(link).toMatch(/class="button primary[^"]*"/);
			expect(text(link)).toBe('Descargar mi ticket');
			expect(ticket).toContain('add-nudge');
			const image = /<img[^>]*>/.exec(ticket)![0];
			expect(image).toContain(`src="${href}"`);
			expect(image).toContain('alt="Tu ticket con las chances de la compra MG-NBAK33CK"');
			expect(image).toContain('loading="lazy"');
			expect(image).toContain('decoding="async"');
			// After the heading and the email line, before the receipt panel.
			expect(html.indexOf('Te enviamos el comprobante')).toBeLessThan(html.indexOf(ticket));
			expect(html.indexOf(ticket)).toBeLessThan(html.indexOf('class="panel receipt'));
		});

		it('without an email on the order, offers the ticket without saying it is in the email', () => {
			const shown = text(block(paid({ email: null }))!);
			expect(shown).not.toContain('Ya tenés todo en tu email.');
			expect(shown).toContain('Descargar mi ticket');
			expect(shown).toContain('Tu ticket tiene tus chances, para que las revises el día del sorteo.');
		});

		it('is not offered while the payment waits, after it fails or expires, or for a purchase without chances', () => {
			for (const status of ['pending_payment', 'payment_failed', 'expired']) {
				const html = render(ResultPage, { props: { data: { order: { ...order(status), entries: [], chances: { count: 2, campaign: 'Moto 0 km' } }, accessCode: 'Y6GZQ6SUXF' } } as never }).body;
				expect(block(html), status).toBeNull();
				expect(html).not.toContain('Descargar mi ticket');
			}
			const withoutChances = page('paid');
			expect(block(withoutChances)).toBeNull();
			expect(withoutChances).not.toContain('/checkout/resultado/ticket');
			// The rest of a paid order stays: the receipt, the screenshot hint and "Copiar resumen".
			expect(text(withoutChances)).toContain('Sacale una captura a esta pantalla.');
			expect(withoutChances).toMatch(/<button[^>]*type="button"[^>]*>Copiar resumen<\/button>/);
		});

		it('keeps the receipt panel, the screenshot hint and "Copiar resumen" beside the ticket', () => {
			const html = paid();
			expect(html).toContain('class="panel receipt');
			expect(text(html)).toContain('Sacale una captura a esta pantalla.');
			expect(text(html)).toContain('Tus chances (2): N.º 0007, N.º 0008');
			expect(html).toMatch(/<button[^>]*type="button"[^>]*>Copiar resumen<\/button>/);
		});
	});
});
