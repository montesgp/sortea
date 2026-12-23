import { describe, expect, it } from 'vitest';
import { blockContentFromForm, contentIssue, editableRows, faqOrder, faqPositionFromForm, homeProductPicker, nextFaqOrder } from './cms-form';

function form(entries: Record<string, string | string[]>): FormData {
	const data = new FormData();
	for (const [key, value] of Object.entries(entries)) for (const one of [value].flat()) data.append(key, one);
	return data;
}

describe('block content from the editor form', () => {
	it('builds the home block, dropping empty rows and empty optional fields', () => {
		const content = blockContentFromForm(
			'home',
			form({
				heroStyle: 'garage',
				processStyle: 'list',
				heroTitle: ' Acá las motos vuelven a arrancar ',
				heroLead: 'Taller y restauraciones.',
				heroImage: 'media:abc',
				heroImageAlt: '',
				heroVideoUrl: '',
				servicesTitle: 'Servicios',
				'services.0.title': 'Taller',
				'services.0.body': 'Service completo.',
				'services.1.title': '',
				'services.1.body': '',
				'services.2.title': 'Clásicas',
				'services.2.body': 'Motos con historia.',
				processTitle: '',
				ctaTitle: 'Seguinos',
				ctaBody: ''
			})
		);
		expect(content).toEqual({
			heroStyle: 'garage',
			processStyle: 'list',
			heroTitle: 'Acá las motos vuelven a arrancar',
			heroLead: 'Taller y restauraciones.',
			heroImage: 'media:abc',
			heroImageAlt: null,
			heroVideoUrl: null,
			servicesTitle: 'Servicios',
			services: [
				{ title: 'Taller', body: 'Service completo.' },
				{ title: 'Clásicas', body: 'Motos con historia.' }
			],
			processTitle: null,
			process: [],
			ctaTitle: 'Seguinos',
			ctaBody: null,
			productIds: []
		});
	});

	it('reads the products checked for the home, none meaning every product (2026-10-18b)', () => {
		const data = form({ heroTitle: 'T', heroLead: 'L' });
		data.append('productId', '11111111-1111-4111-8111-111111111111');
		data.append('productId', '22222222-2222-4222-8222-222222222222');
		expect(blockContentFromForm('home', data)).toMatchObject({ productIds: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'] });
	});

	it('keeps a half-filled row so the API can point at the missing field', () => {
		const content = blockContentFromForm('legal.terms', form({ version: '2026-11', 'sections.0.title': 'Compra', 'sections.0.body': '' }));
		expect(content).toEqual({ version: '2026-11', sections: [{ title: 'Compra', body: '' }] });
	});

	it('reads the banner switch and the other blocks', () => {
		expect(blockContentFromForm('announcement', form({ enabled: 'on', text: 'Abrió la campaña', linkUrl: '/sorteos/moto', linkLabel: '' }))).toEqual({
			enabled: true,
			text: 'Abrió la campaña',
			linkUrl: '/sorteos/moto',
			linkLabel: null,
			showClosingCampaign: false,
			devices: { desktop: false, tablet: false, phone: false }
		});
		// Owner feedback 2026-11-15b S5: the devices it shows on, one checkbox each.
		expect(blockContentFromForm('announcement', form({ text: 'Aviso', device: ['desktop', 'phone'] }))).toMatchObject({ devices: { desktop: true, tablet: false, phone: true } });
		expect(blockContentFromForm('announcement', form({ text: 'Aviso', linkUrl: '' }))).toMatchObject({ enabled: false, linkUrl: null });
		// Owner feedback 2026-11-15 S3: the switch for the campaign closing first.
		expect(blockContentFromForm('announcement', form({ text: 'Aviso', showClosingCampaign: 'on' }))).toMatchObject({ showClosingCampaign: true });
		expect(blockContentFromForm('brand', form({ logo: '', logoAlt: 'Taller Demo', tagline: 'Motos' }))).toEqual({ logo: null, logoAlt: 'Taller Demo', tagline: 'Motos', linksSubtitle: null });
		// odd/tasks/link-page.md S4: the link page's own subtitle, empty when not set.
		expect(blockContentFromForm('brand', form({ logo: '', logoAlt: 'Taller Demo', tagline: 'Motos', linksSubtitle: ' Motos con historia ' }))).toMatchObject({ linksSubtitle: 'Motos con historia' });
		expect(blockContentFromForm('seo', form({ title: 'Taller Demo', description: 'Taller', image: 'media:x', shopImage: '' }))).toEqual({ title: 'Taller Demo', description: 'Taller', image: 'media:x', shopImage: null });
		// Owner feedback 2026-11-15d S4: the shop's own share image.
		expect(blockContentFromForm('seo', form({ title: 'Taller Demo', description: 'Taller', image: '', shopImage: 'media:y' }))).toMatchObject({ image: null, shopImage: 'media:y' });
	});
});

describe('home product picker', () => {
	const stored = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
	const products = [
		{ id: stored[0]!, name: 'Calco', status: 'active', activeVariants: 1 },
		{ id: '33333333-3333-4333-8333-333333333333', name: 'Remera', status: 'active', activeVariants: 2 },
		{ id: '44444444-4444-4444-8444-444444444444', name: 'Borrador', status: 'draft', activeVariants: 1 },
		{ id: '55555555-5555-4555-8555-555555555555', name: 'Sin variantes', status: 'active', activeVariants: 0 }
	];

	it('offers the products for sale, checking the stored ones', () => {
		expect(homeProductPicker(products, stored)).toEqual({
			choices: [
				{ id: stored[0], name: 'Calco', checked: true },
				{ id: '33333333-3333-4333-8333-333333333333', name: 'Remera', checked: false }
			],
			kept: []
		});
	});

	it('keeps the stored choice when the list could not be loaded, so saving does not clear it', () => {
		const picker = homeProductPicker(null, stored);
		expect(picker).toEqual({ choices: [], kept: stored });
		const data = form({ heroTitle: 'T', heroLead: 'L' });
		for (const id of picker.kept) data.append('productId', id);
		expect(blockContentFromForm('home', data)).toMatchObject({ productIds: stored });
		expect(homeProductPicker(null, undefined)).toEqual({ choices: [], kept: [] });
	});
});

describe('gallery from the editor form', () => {
	it('builds photos with their credits, dropping empty rows and empty optional fields', () => {
		const content = blockContentFromForm(
			'gallery',
			form({
				enabled: 'on',
				showInMenu: 'on',
				title: ' Restauraciones ',
				lead: '',
				note: 'Fotos de ejemplo.',
				'items.0.image': '/tenants/taller-demo/restauraciones/honda.jpg',
				'items.0.alt': 'Honda CB750 restaurada',
				'items.0.title': 'Honda CB750',
				'items.0.body': 'Cuatro cilindros.',
				'items.0.author': 'Jane Doe',
				'items.0.license': 'CC BY-SA 4.0',
				'items.0.sourceUrl': 'https://commons.wikimedia.org/wiki/File:Honda.jpg',
				'items.1.image': '',
				'items.1.alt': '',
				'items.1.title': '',
				'items.1.body': '',
				'items.1.author': '',
				'items.1.license': '',
				'items.1.sourceUrl': '',
				'items.2.image': 'media:abc',
				'items.2.alt': 'Café racer',
				'items.2.title': 'Café racer',
				'items.2.body': '',
				'items.2.author': '',
				'items.2.license': '',
				'items.2.sourceUrl': ''
			})
		);
		expect(content).toEqual({
			enabled: true,
			showOnHome: false,
			showInMenu: true,
			title: 'Restauraciones',
			lead: null,
			note: 'Fotos de ejemplo.',
			items: [
				{
					image: '/tenants/taller-demo/restauraciones/honda.jpg',
					alt: 'Honda CB750 restaurada',
					title: 'Honda CB750',
					body: 'Cuatro cilindros.',
					credit: { author: 'Jane Doe', license: 'CC BY-SA 4.0', sourceUrl: 'https://commons.wikimedia.org/wiki/File:Honda.jpg' }
				},
				{ image: 'media:abc', alt: 'Café racer', title: 'Café racer', body: null, credit: null }
			]
		});
	});

	it('keeps a half-filled credit so the API can point at the missing part', () => {
		const content = blockContentFromForm('gallery', form({ title: 'Galería', 'items.0.image': '/x.jpg', 'items.0.alt': 'Moto', 'items.0.title': 'Moto', 'items.0.author': 'Jane' }));
		expect(content).toMatchObject({ enabled: false, items: [{ credit: { author: 'Jane', license: '', sourceUrl: '' } }] });
	});

	it('reads the home teaser and menu link checkboxes, off unless checked', () => {
		const photo = { title: 'Galería', 'items.0.image': '/x.jpg', 'items.0.alt': 'Moto', 'items.0.title': 'Moto' };
		expect(blockContentFromForm('gallery', form(photo))).toMatchObject({ showOnHome: false, showInMenu: false });
		expect(blockContentFromForm('gallery', form({ ...photo, showOnHome: 'on' }))).toMatchObject({ showOnHome: true, showInMenu: false });
		expect(blockContentFromForm('gallery', form({ ...photo, showOnHome: 'on', showInMenu: 'on' }))).toMatchObject({ showOnHome: true, showInMenu: true });
	});

	it('names the photo and the part the API rejected', () => {
		expect(contentIssue({ issues: [{ path: 'items.0.credit.sourceUrl', message: 'Usá una dirección https' }] }, 'x')).toBe('Fotos, fila 1 (fuente): Usá una dirección https');
		expect(contentIssue({ issues: [{ path: 'items.2.alt', message: 'Too small' }] }, 'x')).toBe('Fotos, fila 3 (descripción): Too small');
		expect(contentIssue({ issues: [{ path: 'items', message: 'Too small' }] }, 'x')).toBe('Fotos: Too small');
	});
});

describe('editor rows', () => {
	it('offers two empty rows after the existing ones, up to the limit', () => {
		expect(editableRows([{ title: 'A', body: 'a' }], 8)).toEqual([{ title: 'A', body: 'a' }, { title: '', body: '' }, { title: '', body: '' }]);
		expect(editableRows(Array(8).fill({ title: 'A', body: 'a' }), 8)).toHaveLength(8);
		expect(editableRows(undefined, 8)).toHaveLength(2);
	});
});

describe('content issues', () => {
	it('names the field the API rejected', () => {
		expect(contentIssue({ issues: [{ path: 'services.1.body', message: 'Too small' }] }, 'No se pudo guardar')).toBe('Servicios, fila 2 (texto): Too small');
		expect(contentIssue({ issues: [{ path: 'heroVideoUrl', message: 'Usá un enlace de YouTube (https)' }] }, 'x')).toBe('Video: Usá un enlace de YouTube (https)');
		expect(contentIssue(undefined, 'No se pudo guardar')).toBe('No se pudo guardar');
		expect(contentIssue({ issues: [{ path: 'linksSubtitle', message: 'Too big' }] }, 'x')).toBe('Subtítulo de la página de enlaces: Too big');
	});
});

describe('FAQ order in the editor', () => {
	it('shows the stored 0-based position counted from 1', () => {
		expect([0, 1, 2, 3].map(faqOrder)).toEqual([1, 2, 3, 4]);
	});

	it('offers the number after the last question for a new one, also after a deletion leaves a gap', () => {
		expect(nextFaqOrder([0, 1, 2, 3].map((position) => ({ position })))).toBe(5);
		expect(nextFaqOrder([0, 1, 3].map((position) => ({ position })))).toBe(5);
		expect(nextFaqOrder([])).toBe(1);
	});

	it('stores the order typed from 1 as the 0-based position, an empty one first', () => {
		expect(faqPositionFromForm(form({ position: '1' }))).toBe(0);
		expect(faqPositionFromForm(form({ position: ' 5 ' }))).toBe(4);
		expect(faqPositionFromForm(form({ position: '' }))).toBe(0);
		expect(faqPositionFromForm(form({}))).toBe(0);
		expect(faqPositionFromForm(form({ position: String(nextFaqOrder([{ position: 3 }])) }))).toBe(4);
	});
});

// odd/tasks/link-page.md S7, S8: one "Orden" number per channel, the featured radio and its badge.
describe('link page from the editor form', () => {
	const orders = (numbers: Record<string, string>) => Object.fromEntries(Object.entries(numbers).map(([channel, order]) => [`order.${channel}`, order]));

	it('sorts the channels by their number, ties and empty numbers in the default order', () => {
		const content = blockContentFromForm(
			'links',
			form({
				...orders({ raffle: '1', site: '2', instagram: '3', facebook: '3', tiktok: '9', youtube: '4', youtubeShorts: '', maps: '5', whatsapp: '4' }),
				featured: 'raffle',
				badge: ' Sorteo en curso '
			})
		);
		expect(content).toEqual({
			featured: 'raffle',
			badge: 'Sorteo en curso',
			order: ['raffle', 'site', 'facebook', 'instagram', 'youtube', 'whatsapp', 'maps', 'tiktok', 'youtubeShorts'],
			image: null
		});
	});

	it('features nothing with "Ninguno" and keeps an empty badge as none', () => {
		expect(blockContentFromForm('links', form({ featured: '', badge: '', image: '' }))).toEqual({
			featured: null,
			badge: null,
			order: ['raffle', 'facebook', 'instagram', 'youtube', 'youtubeShorts', 'tiktok', 'maps', 'whatsapp', 'site'],
			image: null
		});
	});

	// odd/tasks/direct-raffle-checkout.md S3, S10: the raffle link goes to the shop or straight to Mercado Pago for one product.
	it('sends the raffle link destination: the shop, or the direct payment with its product', () => {
		const variantId = '00000000-0000-4000-8000-000000000001';
		expect(blockContentFromForm('links', form({ featured: 'raffle', raffleCheckoutMode: 'shop', raffleVariantId: variantId }))).toMatchObject({ raffleCheckout: { mode: 'shop' } });
		expect(blockContentFromForm('links', form({ featured: 'raffle', raffleCheckoutMode: 'direct', raffleVariantId: variantId }))).toMatchObject({ raffleCheckout: { mode: 'direct', variantId } });
		// Without a product the API answers under the field.
		expect(blockContentFromForm('links', form({ featured: 'raffle', raffleCheckoutMode: 'direct', raffleVariantId: '' }))).toMatchObject({ raffleCheckout: { mode: 'direct', variantId: '' } });
	});

	// odd/tasks/enlaces-via-sorteo.md S1: the third choice is the direct payment through /sorteo, with the same product.
	it('sends the direct payment through /sorteo with its product, and the plain direct payment without the choice', () => {
		const variantId = '00000000-0000-4000-8000-000000000001';
		expect(blockContentFromForm('links', form({ featured: 'raffle', raffleCheckoutMode: 'sorteo', raffleVariantId: variantId })).raffleCheckout).toEqual({ mode: 'direct', variantId, via: 'sorteo' });
		expect(blockContentFromForm('links', form({ featured: 'raffle', raffleCheckoutMode: 'direct', raffleVariantId: variantId })).raffleCheckout).toEqual({ mode: 'direct', variantId });
	});

	// odd/tasks/checkout-loader.md S2: the animation on the way to Mercado Pago.
	it('sends the checkout animation when the form has it', () => {
		expect(blockContentFromForm('links', form({ featured: 'raffle', raffleCheckoutMode: 'direct', checkoutLoader: 'engine' }))).toMatchObject({ checkoutLoader: 'engine' });
		expect(blockContentFromForm('links', form({ featured: 'raffle', checkoutLoader: 'simple' }))).toMatchObject({ checkoutLoader: 'simple' });
		expect(blockContentFromForm('links', form({ featured: 'raffle' }))).not.toHaveProperty('checkoutLoader');
		expect(contentIssue({ issues: [{ path: 'checkoutLoader', message: 'Animación desconocida' }] }, 'x')).toBe('Animación al ir al pago: Animación desconocida');
	});

	it("names the raffle link destination in the API's message", () => {
		expect(contentIssue({ issues: [{ path: 'raffleCheckout.variantId', message: 'Elegí un producto activo' }] }, 'x')).toBe('Destino del link del sorteo: Elegí un producto activo');
	});

	// S9: the image a shared /enlaces link shows.
	it('keeps the chosen preview image', () => {
		expect(blockContentFromForm('links', form({ featured: 'raffle', image: 'media:org/enlaces.png' }))).toMatchObject({ image: 'media:org/enlaces.png' });
	});

	it('names the link page fields in its problems', () => {
		expect(contentIssue({ issues: [{ path: 'badge', message: 'Usá hasta 40 caracteres' }] }, 'x')).toBe('Etiqueta del destacado: Usá hasta 40 caracteres');
		expect(contentIssue({ issues: [{ path: 'featured', message: 'Canal desconocido' }] }, 'x')).toBe('Destacado: Canal desconocido');
	});
});
