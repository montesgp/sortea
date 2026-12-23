import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import LookupPage from './+page.svelte';

// Owner feedback 2026-11-11b, S9: "No veo que se asignó". Each purchase in Consultar names its own
// coupons and their campaign, not only the per-campaign summary.

const text = (html: string) =>
	html
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

const order = (reference: string, status: string, coupons: unknown) => ({
	id: reference,
	reference,
	status,
	totalMinor: 1_000_000,
	currency: 'ARS',
	createdAt: '2026-11-11T19:07:00Z',
	items: [{ name: 'Calcomanía Taller Demo', quantity: 2, kind: 'physical' }],
	downloads: [],
	coupons
});

describe('lookup order coupons (S9)', () => {
	it('each order lists its coupons with the campaign; one without coupons shows none', () => {
		const coupons = { campaign: 'Moto 0 km', entryDigits: 4, entries: [{ number: 0, status: 'eligible' }, { number: 1, status: 'void' }] };
		const result = {
			holder: { firstName: 'Juana', scope: 'contact' },
			orders: [order('TD-PAID0001', 'paid', coupons), order('TD-WAIT0002', 'pending_payment', null)],
			campaigns: []
		};
		const shown = text(render(LookupPage, { props: { data: { result }, form: null } as never }).body);
		expect(shown).toContain('Tus chances para Moto 0 km (2): N.º 0000, N.º 0001 (anulada)');
		expect(shown.match(/Tus chances para/g)).toHaveLength(1);
	});

	// Owner feedback 2026-11-15b S8: the download did nothing on an iPhone from here while the
	// email's link worked. Each file is now a plain link, like the email's, through the session.
	it('downloads each file through a plain link, not a form', () => {
		const paid = { ...order('TD-PAID0001', 'paid', null), id: '00000000-0000-4000-8000-0000000000aa', downloads: [{ assetId: '00000000-0000-4000-8000-0000000000bb', filename: 'TallerDemo-calcomania.png' }] };
		const html = render(LookupPage, { props: { data: { result: { holder: { firstName: 'Juana', scope: 'contact' }, orders: [paid], campaigns: [] } }, form: null } as never }).body;
		expect(html).toMatch(/<a class="button download[^"]*" href="\/consulta\/descargar\/00000000-0000-4000-8000-0000000000aa\/00000000-0000-4000-8000-0000000000bb">Descargar TallerDemo-calcomania\.png<\/a>/);
		expect(html).not.toContain('action="?/download"');
	});
});

// Owner feedback 2026-11-12, S4: the page never claims a code was sent, since the document may have
// no purchases (the API answers the same either way, FR-ENTRY-03). S5: the number field shows the
// same example and format as the checkout, for the default type.
const startPage = (form: unknown = null) => render(LookupPage, { props: { data: {}, form } as never }).body;
const numberInput = (html: string) => /<input[^>]*id="documentNumber"[^>]*>/.exec(html)?.[0] ?? '';

describe('lookup by document (S4, S5)', () => {
	it('says the code goes to the purchase email only when the document has purchases', () => {
		const shown = text(startPage());
		// Owner feedback 2026-11-15b S4: a code at each email the document bought with, each opening its own purchases.
		expect(shown).toContain(
			'Si tu documento tiene compras, te enviamos un código a cada email que usaste al comprar. Con el código del email de tu primera compra ves todas tus compras; con el de otro email, las que hiciste con ese email.'
		);
		expect(shown).not.toContain('Te enviamos un código al email que usaste al comprar.');
	});

	it('the verify step shows the API message as is', () => {
		const message = 'Si el documento tiene compras registradas, enviamos un código de 6 dígitos a cada email que usaste al comprar.';
		const shown = text(startPage({ step: 'verify', challengeId: 'c1', message }));
		expect(shown).toContain(message);
		expect(shown).not.toContain('Te enviamos');
	});

	it('the number field shows the DNI example and format', () => {
		const html = startPage();
		const input = numberInput(html);
		expect(input).toContain('placeholder="Ej.: 30123456"');
		expect(input).toContain('inputmode="numeric"');
		expect(input).toContain('aria-describedby="documentNumber-format"');
		// Owner feedback 2026-11-15b S1: the requirements of the type, ticked while typed, as in checkout.
		const list = /<ul[^>]*id="documentNumber-format"[^>]*>([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? '';
		expect(text(list)).toBe('7 u 8 números');
		expect(list).not.toMatch(/class="[^"]*\bok\b/);
		expect(input).not.toMatch(/class="[^"]*\bvalid\b/);
	});

	it('still posts documentType and documentNumber to the start action', () => {
		const html = startPage();
		expect(html).toMatch(/<form method="POST" action="\?\/start"/);
		const select = /<select id="documentType"[\s\S]*?<\/select>/.exec(html)?.[0] ?? '';
		expect(select).toContain('name="documentType"');
		expect([...select.matchAll(/<option value="([A-Z]+)"[^>]*>([^<]+)</g)].map((match) => [match[1], match[2]])).toEqual([
			['DNI', 'DNI'],
			['CUIT', 'CUIT/CUIL'],
			['PASSPORT', 'Pasaporte']
		]);
		expect(numberInput(html)).toContain('name="documentNumber"');
		expect(numberInput(html)).toMatch(/\brequired\b/);
	});
});

// odd/tasks/direct-raffle-checkout.md S11 (L9, L10): a direct-link buyer without email gets no code.
// The page always offers the organization's WhatsApp, whatever was typed and whatever the API said,
// so it never tells who bought; it is left out only when the organization has no WhatsApp.
describe('lookup help by WhatsApp (S11)', () => {
	const site = (whatsapp?: string) => ({ organization: { name: 'Taller Demo', timezone: 'America/Argentina/Buenos_Aires' }, contact: whatsapp ? { whatsapp } : {} });
	const pageWith = (whatsapp: string | undefined, form: unknown = null) => render(LookupPage, { props: { data: { site: site(whatsapp) }, form } as never }).body;
	const message = 'Hola, pagué desde el enlace del sorteo y no me llega el código para consultar mis compras. Les paso mi documento para que las revisen:';
	const forms = [
		null,
		{ step: 'start', message: 'Ingresá tu número de documento' },
		{ step: 'verify', challengeId: 'c1', message: 'Si el documento tiene compras registradas, enviamos un código de 6 dígitos a cada email que usaste al comprar.' },
		{ step: 'verify', challengeId: 'c1', error: 'El código no es válido' },
		{ step: 'receipt', message: 'No encontramos esa compra' }
	];

	it('shows the line with the prefilled WhatsApp message in every step and answer', () => {
		for (const form of forms) {
			const html = pageWith('+54 9 11 2345-6789', form);
			expect(text(html)).toContain('¿Pagaste desde el enlace del sorteo y no te llega el código? Escribinos por WhatsApp');
			expect(html).toContain(`href="https://wa.me/5491123456789?text=${encodeURIComponent(message)}"`);
		}
	});

	it('is the same whatever document was typed', () => {
		const line = (form: unknown) => /<p class="help[^"]*"[\s\S]*?<\/p>/.exec(pageWith('+54 9 11 2345-6789', form))?.[0];
		expect(line({ step: 'start', message: 'x', documentNumber: '30123456' })).toBe(line({ step: 'start', message: 'x', documentNumber: '99999999' }));
		expect(line(null)).toBeDefined();
	});

	it('is left out when the organization has no WhatsApp', () => {
		for (const form of forms) {
			const html = pageWith(undefined, form);
			expect(text(html)).not.toContain('no te llega el código');
			expect(html).not.toContain('wa.me');
		}
	});
});
