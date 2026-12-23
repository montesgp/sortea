import { cmsBlockKeys } from '@sortea/domain';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';

// odd/tasks/link-page.md S7, S8: Sitio edits the link page: one row per channel with its "Orden",
// the featured link (or none) and the badge above it, saved as a draft and published like every block.

const page = { url: new URL('https://tienda.test/admin/sitio?tab=enlaces') };
vi.mock('$app/state', () => ({ page }));

const SitePage = (await import('./+page.svelte')).default;

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const media = [
	{ id: 'm1', kind: 'image', ref: 'media:org/enlaces.png', url: 'https://media.test/org/enlaces.png', filename: 'enlaces.png' },
	{ id: 'm2', kind: 'video', ref: 'media:org/video.mp4', url: 'https://media.test/org/video.mp4', filename: 'video.mp4' }
];

function editor(links: Record<string, unknown> | null, form: unknown = null) {
	const blocks = cmsBlockKeys.map((key) => ({ key, version: 1, published: key === 'links' ? links : null, publishedAt: null, draft: null, draftUpdatedAt: null, revisions: [] }));
	return render(SitePage, {
		props: { data: { session: { organization: { timezone: 'America/Argentina/Buenos_Aires' } }, blocks, media, faqs: [], products: null, legal: { termsVersion: '1', privacyVersion: '1' } }, form } as never
	}).body;
}

/** Each channel row: its legend, its "Orden" value and whether it is the featured one. */
const rows = (html: string) =>
	[...html.matchAll(/<fieldset class="link-row[^"]*"[^>]*>([\s\S]*?)<\/fieldset>/g)].map((match) => ({
		label: text(/<legend[^>]*>([\s\S]*?)<\/legend>/.exec(match[1]!)?.[1] ?? ''),
		order: /<input[^>]*type="number"[^>]*>/.exec(match[1]!)?.[0].match(/value="(\d*)"/)?.[1],
		featured: /<input[^>]*type="radio"[^>]*>/.exec(match[1]!)?.[0].includes('checked') ?? false
	}));

describe('link page editor (S7, S8)', () => {
	it('lists one row per channel in the stored order, with its number, the featured radio and the badge field', () => {
		const html = editor({ featured: 'facebook', badge: 'Nuevo video', order: ['facebook', 'instagram', 'raffle'] });
		expect(html).toContain('<form method="POST" action="?tab=enlaces&amp;/save"');
		expect(html).toContain('<input type="hidden" name="key" value="links"');
		expect(rows(html)).toEqual([
			{ label: 'Facebook', order: '1', featured: true },
			{ label: 'Instagram', order: '2', featured: false },
			{ label: 'Participá del sorteo', order: '3', featured: false },
			{ label: 'YouTube', order: '4', featured: false },
			{ label: 'YouTube Shorts', order: '5', featured: false },
			{ label: 'TikTok', order: '6', featured: false },
			{ label: 'Cómo llegar', order: '7', featured: false },
			{ label: 'WhatsApp', order: '8', featured: false },
			{ label: 'Sitio web', order: '9', featured: false }
		]);
		const order = /<input[^>]*name="order\.raffle"[^>]*>/.exec(html)?.[0] ?? '';
		expect(order).toContain('type="number"');
		expect(order).toContain('min="1"');
		expect(order).toContain('max="9"');
		expect(html).toMatch(/<label for="order-raffle">Orden<\/label>/);
		expect(html).toMatch(/<input[^>]*type="radio"[^>]*name="featured"[^>]*value="facebook"[^>]*checked/);
		expect(html).toMatch(/<input[^>]*type="radio"[^>]*name="featured"[^>]*value=""/);
		expect(text(html)).toContain('Ninguno');
		expect(html).toContain('<label for="badge">Etiqueta del destacado</label>');
		const badge = /<input id="badge"[^>]*>/.exec(html)?.[0] ?? '';
		expect(badge).toContain('maxlength="40"');
		expect(badge).toContain('value="Nuevo video"');
		expect(html).toContain('Texto corto arriba del destacado, por ejemplo «Sorteo en curso». No afirmes datos que no medimos, como «el más usado».');
		expect(html).toContain('value="draft"');
		expect(html).toContain('value="publish"');
	});

	it('shows the default order with the raffle featured before the block is saved', () => {
		const html = editor(null);
		expect(rows(html).map((row) => row.label)).toEqual(['Participá del sorteo', 'Facebook', 'Instagram', 'YouTube', 'YouTube Shorts', 'TikTok', 'Cómo llegar', 'WhatsApp', 'Sitio web']);
		expect(rows(html)[0]!.featured).toBe(true);
	});

	it('checks "Ninguno" when nothing is featured', () => {
		const html = editor({ featured: null, badge: null, order: [] });
		expect(rows(html).every((row) => !row.featured)).toBe(true);
		expect(html).toMatch(/<input[^>]*type="radio"[^>]*name="featured"[^>]*value=""[^>]*checked/);
	});

	it('keeps what was typed after a rejected save', () => {
		const html = editor(null, { target: 'links', ok: false, message: 'Etiqueta del destacado: Usá hasta 40 caracteres', content: { featured: 'site', badge: 'x'.repeat(41), order: ['site'] } });
		expect(text(html)).toContain('Etiqueta del destacado: Usá hasta 40 caracteres');
		expect(rows(html)[0]).toEqual({ label: 'Sitio web', order: '1', featured: true });
	});
});

// S9: the image a shared /enlaces link shows, chosen like every block image.
describe('link page preview image (S9)', () => {
	it('offers the library images under "Imagen al compartir" with its hint, the stored one selected', () => {
		const html = editor({ featured: 'raffle', badge: null, order: [], image: 'media:org/enlaces.png' });
		expect(html).toContain('<label for="image">Imagen al compartir</label>');
		const select = /<select id="image" name="image"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
		expect(select).toMatch(/<option value="">Sin imagen<\/option>/);
		expect(select).toMatch(/<option value="media:org\/enlaces.png" selected[^>]*>enlaces.png<\/option>/);
		expect(select).not.toContain('video.mp4');
		expect(html).toMatch(/<img class="thumb[^"]*" src="https:\/\/media.test\/org\/enlaces.png"/);
		expect(text(html)).toContain('Lo que muestran WhatsApp, Facebook y otras redes al compartir /enlaces. 1200 × 630 px.');
	});

	it('keeps a same-site image set outside the library', () => {
		const html = editor({ featured: 'raffle', badge: null, order: [], image: '/tenants/taller-demo/enlaces.png' });
		expect(html).toMatch(/<option value="\/tenants\/taller-demo\/enlaces.png" selected[^>]*>Actual: \/tenants\/taller-demo\/enlaces.png<\/option>/);
	});
});

// S10: with JavaScript the rows become a sortable list; the handle and the buttons render hidden,
// so without it only the "Orden" numbers show and still work.
describe('drag and drop ordering (S10)', () => {
	/** Each channel row: its channel and its markup. */
	const channelRows = (html: string) => [...html.matchAll(/<fieldset class="link-row[^"]*"[^>]*data-channel="([^"]*)"[^>]*>([\s\S]*?)<\/fieldset>/g)].map((match) => ({ channel: match[1]!, html: match[2]! }));

	it('gives every row a drag handle and "Subir"/"Bajar" buttons named after its channel, hidden until the script runs', () => {
		const rows = channelRows(editor({ featured: 'raffle', badge: null, order: ['facebook', 'instagram'] }));
		expect(rows.map((row) => row.channel)).toEqual(['facebook', 'instagram', 'raffle', 'youtube', 'youtubeShorts', 'tiktok', 'maps', 'whatsapp', 'site']);
		for (const row of rows) {
			expect(row.html, row.channel).toMatch(/<span class="handle[^"]*"[^>]*aria-hidden="true"[^>]*hidden/);
			expect(row.html, row.channel).toMatch(/<div class="move-buttons[^"]*"[^>]*hidden/);
			expect(row.html, row.channel).toMatch(/<button type="button"[^>]*>Subir<\/button>/);
			expect(row.html, row.channel).toMatch(/<button type="button"[^>]*>Bajar<\/button>/);
		}
		// The first cannot go up and the last cannot go down.
		expect(rows[0]!.html).toMatch(/<button type="button"[^>]*aria-label="Subir Facebook"[^>]*disabled/);
		expect(rows[0]!.html).toMatch(/<button type="button" aria-label="Bajar Facebook"(?![^>]*disabled)[^>]*>/);
		expect(rows.at(-1)!.html).toMatch(/<button type="button"[^>]*aria-label="Bajar Sitio web"[^>]*disabled/);
	});

	it('announces the new place through a polite live region', () => {
		expect(editor(null)).toMatch(/<p class="visually-hidden" aria-live="polite"[^>]*><\/p>/);
	});
});

// odd/tasks/direct-raffle-checkout.md S3, S10: "Destino del link del sorteo" sends the raffle link to
// the shop (the default) or straight to Mercado Pago for one active digital product; the API checks it.
describe('raffle link destination (S3, S10)', () => {
	const variantId = '00000000-0000-4000-8000-000000000001';
	const directProducts = [
		{ variantId, label: 'Calcomanía digital · $ 5.500' },
		{ variantId: '00000000-0000-4000-8000-000000000002', label: 'Manual digital · $ 12.000' }
	];
	function destination(links: Record<string, unknown> | null, form: unknown = null, products: unknown = directProducts) {
		const blocks = cmsBlockKeys.map((key) => ({ key, version: 1, published: key === 'links' ? links : null, publishedAt: null, draft: null, draftUpdatedAt: null, revisions: [] }));
		const html = render(SitePage, {
			props: { data: { session: { organization: { timezone: 'America/Argentina/Buenos_Aires' } }, blocks, media, faqs: [], products: null, directProducts: products, legal: { termsVersion: '1', privacyVersion: '1' } }, form } as never
		}).body;
		return /<fieldset class="raffle-checkout[^"]*"[^>]*>([\s\S]*?)<\/fieldset>/.exec(html)?.[1] ?? '';
	}
	const radio = (html: string, value: string) => new RegExp(`<input[^>]*type="radio"[^>]*name="raffleCheckoutMode"[^>]*value="${value}"[^>]*>`).exec(html)?.[0] ?? '';

	it('offers the shop, checked by default, or the direct payment with the products and their price', () => {
		const html = destination(null);
		expect(text(/<legend[^>]*>([\s\S]*?)<\/legend>/.exec(html)?.[1] ?? '')).toBe('Destino del link del sorteo');
		expect(radio(html, 'shop')).toContain('checked');
		expect(radio(html, 'direct')).not.toContain('checked');
		expect(text(html)).toContain('Tienda');
		expect(text(html)).toContain('Pago directo en Mercado Pago');
		expect(html).toMatch(/<label for="raffle-variant">Producto del pago directo<\/label>/);
		const select = /<select id="raffle-variant" name="raffleVariantId"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
		expect([...select.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((match) => [match[1], match[2]])).toEqual([
			['', 'Elegí un producto'],
			[variantId, 'Calcomanía digital · $ 5.500'],
			['00000000-0000-4000-8000-000000000002', 'Manual digital · $ 12.000']
		]);
		expect(text(html)).toContain('Quien toca el botón va directo a pagar en Mercado Pago, sin carrito ni formulario: sus datos llegan con el pago.');
	});

	it('shows a stored direct payment with its product selected', () => {
		const html = destination({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId } });
		expect(radio(html, 'direct')).toContain('checked');
		expect(radio(html, 'shop')).not.toContain('checked');
		expect(html).toMatch(new RegExp(`<option value="${variantId}" selected`));
	});

	// odd/tasks/enlaces-via-sorteo.md S1: the third choice sends the raffle link to /sorteo, with the same product field.
	it('offers the way through /sorteo and shows it stored with its product selected', () => {
		const empty = destination(null);
		expect(radio(empty, 'sorteo')).not.toContain('checked');
		expect(text(empty)).toContain('Elegir chances en /sorteo y pagar en Mercado Pago');
		const html = destination({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId, via: 'sorteo' } });
		expect(radio(html, 'sorteo')).toContain('checked');
		expect(radio(html, 'direct')).not.toContain('checked');
		expect(radio(html, 'shop')).not.toContain('checked');
		expect(html).toMatch(new RegExp(`<option value="${variantId}" selected`));
		expect(radio(destination({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId } }), 'sorteo')).not.toContain('checked');
	});

	it("shows the API's refusal under the field, keeping what was chosen", () => {
		const form = {
			target: 'links',
			ok: false,
			message: 'Destino del link del sorteo: Elegí un producto activo',
			issue: { path: 'raffleCheckout.variantId', message: 'Elegí un producto activo' },
			content: { featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId } }
		};
		const html = destination(null, form);
		expect(radio(html, 'direct')).toContain('checked');
		expect(html).toMatch(/<p class="error"[^>]*id="raffle-variant-error"[^>]*>Elegí un producto activo<\/p>/);
		expect(/<select id="raffle-variant"[^>]*>/.exec(html)?.[0]).toContain('aria-describedby="raffle-variant-hint raffle-variant-error"');
		// Another field's refusal is not shown here.
		expect(destination(null, { ...form, issue: { path: 'badge', message: 'Usá hasta 40 caracteres' } })).not.toContain('raffle-variant-error');
	});

	it('keeps a stored product when the products could not be loaded', () => {
		const html = destination({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId } }, null, null);
		expect(html).toMatch(new RegExp(`<option value="${variantId}" selected[^>]*>Producto guardado</option>`));
		expect(text(html)).toContain('No pudimos cargar los productos. Probá recargar la página.');
	});
});

// odd/tasks/checkout-loader.md S2: "Animación al ir al pago", next to the destination, chooses what the
// buyer sees while Mercado Pago opens: the simple loader (the default) or the engine.
describe('checkout animation (checkout-loader S2)', () => {
	function setting(links: Record<string, unknown> | null) {
		const html = editor(links);
		return { html, fieldset: /<fieldset class="loader-setting[^"]*"[^>]*>([\s\S]*?)<\/fieldset>/.exec(html)?.[1] ?? '' };
	}
	const radio = (html: string, value: string) => new RegExp(`<input[^>]*type="radio"[^>]*name="checkoutLoader"[^>]*value="${value}"[^>]*>`).exec(html)?.[0] ?? '';

	it('offers "Simple", checked by default, and "Motor (pistones y combustible)", right after the destination', () => {
		const { html, fieldset } = setting(null);
		expect(text(/<legend[^>]*>([\s\S]*?)<\/legend>/.exec(fieldset)?.[1] ?? '')).toBe('Animación al ir al pago');
		expect(radio(fieldset, 'simple')).toContain('checked');
		expect(radio(fieldset, 'engine')).not.toContain('checked');
		expect(text(fieldset)).toContain('Simple');
		expect(text(fieldset)).toContain('Motor (pistones y combustible)');
		expect(text(fieldset)).toContain('Se ve con el pago directo, mientras se abre Mercado Pago.');
		expect(html.indexOf('class="raffle-checkout')).toBeLessThan(html.indexOf('class="loader-setting'));
	});

	it('shows the stored engine animation checked', () => {
		const { fieldset } = setting({ featured: 'raffle', badge: null, order: [], raffleCheckout: { mode: 'direct', variantId: '00000000-0000-4000-8000-000000000001' }, checkoutLoader: 'engine' });
		expect(radio(fieldset, 'engine')).toContain('checked');
		expect(radio(fieldset, 'simple')).not.toContain('checked');
	});
});
