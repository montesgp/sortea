import { describe, expect, it } from 'vitest';
import {
	checkLegalVersion,
	cmsBlockKeys,
	collectMediaRefs,
	faqInputSchema,
	MEDIA_MAX_BYTES,
	mediaStoragePath,
	parseCmsBlock,
	resolveMediaRefs,
	sniffImage,
	youtubeVideoId
} from '../src';

const org = '6f1c2a5e-0b8d-4e7a-9c3f-2d1e0a9b8c7d';
const sha = 'a'.repeat(64);

describe('CMS blocks', () => {
	it('knows every editable block', () => {
		expect(cmsBlockKeys).toEqual(['brand', 'home', 'seo', 'announcement', 'gallery', 'links', 'legal.terms', 'legal.privacy']);
	});

	it('accepts the home content seeded for both demo organizations', () => {
		const garage = {
			heroStyle: 'garage',
			processStyle: 'pistons',
			heroTitle: 'Acá las motos vuelven a arrancar',
			heroLead: 'Taller, restauraciones, clásicas y coleccionables.',
			heroImage: '/tenants/taller-demo/taller.jpg',
			heroImageAlt: 'Honda CRF supermotard',
			servicesTitle: 'Lo que pasa en el garage',
			services: [{ title: 'Taller', body: 'Diagnóstico y mantenimiento.' }],
			processTitle: 'Así encaramos una restauración',
			process: [{ title: 'Desarme', body: 'Fotos, inventario y diagnóstico.' }],
			ctaTitle: 'Seguinos en Instagram',
			ctaBody: 'Ahí mostramos los trabajos del taller.'
		};
		expect(parseCmsBlock('home', garage).success).toBe(true);

		const plain = parseCmsBlock('home', { heroTitle: 'Pista Sur', heroLead: 'Segundo tenant.', heroImage: null, services: [], process: [], ctaTitle: 'Demo', ctaBody: 'Demo.' });
		expect(plain.success).toBe(true);
		expect(plain.success && plain.data).toMatchObject({ heroStyle: 'simple', processStyle: 'list', heroVideoUrl: null });
	});

	it('rejects unknown keys, unsafe links and oversized lists', () => {
		expect(parseCmsBlock('footer' as never, {}).success).toBe(false);
		expect(parseCmsBlock('brand', { logo: 'http://evil.test/logo.png', logoAlt: 'x', tagline: 'x' }).success).toBe(false);
		expect(parseCmsBlock('brand', { logo: 'javascript:alert(1)', logoAlt: 'x', tagline: 'x' }).success).toBe(false);
		expect(parseCmsBlock('brand', { logo: '//evil.test/logo.png', logoAlt: 'x', tagline: 'x' }).success).toBe(false);
		expect(parseCmsBlock('brand', { logo: '/tenants/taller-demo/logo.png', logoAlt: 'x', tagline: 'x' }).success).toBe(true);
		const service = { title: 'Taller', body: 'Mantenimiento.' };
		expect(parseCmsBlock('home', { heroTitle: 'Hola', heroLead: 'Lead', services: Array(9).fill(service), process: [] }).success).toBe(false);
		expect(parseCmsBlock('announcement', { enabled: true, text: 'Abrió la campaña', linkUrl: 'javascript:alert(1)', linkLabel: 'Ver' }).success).toBe(false);
		expect(parseCmsBlock('announcement', { enabled: true, text: 'Abrió la campaña', linkUrl: '//evil.test/x', linkLabel: 'Ver' }).success).toBe(false);
		expect(parseCmsBlock('announcement', { enabled: true, text: 'Abrió la campaña', linkUrl: '/sorteos/moto', linkLabel: 'Ver' }).success).toBe(true);
	});

	// odd/tasks/link-page.md S4: the link page's subtitle is optional; without it the page uses the tagline.
	it('keeps an optional subtitle for the link page in the brand block, up to 160 characters', () => {
		const brand = { logo: null, logoAlt: 'Taller Demo', tagline: 'Motos y más' };
		const without = parseCmsBlock('brand', brand);
		expect(without.success && without.data.linksSubtitle).toBeUndefined();
		expect(parseCmsBlock('brand', { ...brand, linksSubtitle: null })).toEqual({ success: true, data: { ...brand, linksSubtitle: null } });
		expect(parseCmsBlock('brand', { ...brand, linksSubtitle: '  Restauramos motos y te contamos su historia.  ' })).toEqual({
			success: true,
			data: { ...brand, linksSubtitle: 'Restauramos motos y te contamos su historia.' }
		});
		expect(parseCmsBlock('brand', { ...brand, linksSubtitle: 'x'.repeat(160) }).success).toBe(true);
		const long = parseCmsBlock('brand', { ...brand, linksSubtitle: 'x'.repeat(161) });
		expect(long.success).toBe(false);
		expect(!long.success && long.issues.map((issue) => issue.path)).toEqual(['linksSubtitle']);
	});

	// Owner feedback 2026-11-15 S3: the bar can show the campaign closing first; off unless turned on.
	it('reads the option to show the campaign closing first, off for announcements saved without it', () => {
		const saved = { enabled: true, text: 'Sitio de pruebas', linkUrl: null, linkLabel: null };
		expect(parseCmsBlock('announcement', saved)).toMatchObject({ success: true, data: { showClosingCampaign: false } });
		expect(parseCmsBlock('announcement', { ...saved, showClosingCampaign: true })).toMatchObject({ success: true, data: { showClosingCampaign: true } });
		expect(parseCmsBlock('announcement', { ...saved, showClosingCampaign: 'yes' }).success).toBe(false);
	});

	// Owner feedback 2026-11-15b S5-S6: the devices the bar shows on, and its own text required only while it is shown.
	it('reads the devices to show the bar on, all of them for announcements saved without the option', () => {
		const saved = { enabled: true, text: 'Sitio de pruebas', linkUrl: null, linkLabel: null };
		expect(parseCmsBlock('announcement', saved)).toMatchObject({ success: true, data: { devices: { desktop: true, tablet: true, phone: true } } });
		const phoneOnly = { ...saved, devices: { desktop: false, tablet: false, phone: true } };
		expect(parseCmsBlock('announcement', phoneOnly)).toMatchObject({ success: true, data: { devices: { desktop: false, tablet: false, phone: true } } });
		expect(parseCmsBlock('announcement', { ...saved, devices: { desktop: 'yes', tablet: true, phone: true } }).success).toBe(false);
	});

	it('asks for its own text only while that text is shown', () => {
		const campaignOnly = { enabled: false, text: '', linkUrl: null, linkLabel: null, showClosingCampaign: true };
		expect(parseCmsBlock('announcement', campaignOnly)).toMatchObject({ success: true, data: { text: '' } });
		expect(parseCmsBlock('announcement', { enabled: false, linkUrl: null, linkLabel: null, showClosingCampaign: true })).toMatchObject({ success: true, data: { text: '' } });
		expect(parseCmsBlock('announcement', { ...campaignOnly, enabled: true })).toMatchObject({ success: false, issues: [{ path: 'text', message: 'Escribí el texto del aviso' }] });
	});

	it('only accepts YouTube links as videos', () => {
		const home = { heroTitle: 'Hola', heroLead: 'Lead', services: [], process: [] };
		expect(parseCmsBlock('home', { ...home, heroVideoUrl: 'https://youtu.be/dQw4w9WgXcQ' }).success).toBe(true);
		expect(parseCmsBlock('home', { ...home, heroVideoUrl: 'https://vimeo.com/123456' }).success).toBe(false);
		expect(youtubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
		expect(youtubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ?si=x')).toBe('dQw4w9WgXcQ');
		expect(youtubeVideoId('http://youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
		expect(youtubeVideoId('https://youtube.com.evil.test/watch?v=dQw4w9WgXcQ')).toBeNull();
	});

	it('requires SEO text within search engine limits', () => {
		expect(parseCmsBlock('seo', { title: 'Taller Demo', description: 'Taller en Pergamino', image: null }).success).toBe(true);
		expect(parseCmsBlock('seo', { title: 'x'.repeat(71), description: 'Taller', image: null }).success).toBe(false);
		expect(parseCmsBlock('seo', { title: 'Taller Demo', description: 'x'.repeat(201), image: null }).success).toBe(false);
		// Owner feedback 2026-11-15d S4: the shop has its own share image, optional and empty by default.
		expect(parseCmsBlock('seo', { title: 'Taller Demo', description: 'Taller', image: null })).toMatchObject({ success: true, data: { shopImage: null } });
		expect(parseCmsBlock('seo', { title: 'Taller Demo', description: 'Taller', image: null, shopImage: '/tenants/taller-demo/tienda.jpg' })).toMatchObject({ success: true, data: { shopImage: '/tenants/taller-demo/tienda.jpg' } });
		expect(parseCmsBlock('seo', { title: 'Taller Demo', description: 'Taller', image: null, shopImage: 'javascript:alert(1)' }).success).toBe(false);
	});

	it('requires legal texts to carry a version and at least one section', () => {
		const doc = { version: '2026-10', sections: [{ title: 'Compra', body: 'La compra se confirma cuando el pago se aprueba.' }] };
		expect(parseCmsBlock('legal.terms', doc).success).toBe(true);
		expect(parseCmsBlock('legal.terms', { ...doc, sections: [] }).success).toBe(false);
		expect(parseCmsBlock('legal.privacy', { ...doc, version: 'versión 1' }).success).toBe(false);
	});
});

describe('home products (2026-10-18b)', () => {
	const home = { heroTitle: 'T', heroLead: 'L' };
	it('defaults to no choice, which the home reads as every product', () => {
		const result = parseCmsBlock('home', home);
		expect(result.success && result.data).toMatchObject({ productIds: [] });
	});

	it('keeps chosen product ids once each and refuses anything that is not an id', () => {
		const id = '11111111-1111-4111-8111-111111111111';
		const result = parseCmsBlock('home', { ...home, productIds: [id, id] });
		expect(result.success && result.data).toMatchObject({ productIds: [id] });
		expect(parseCmsBlock('home', { ...home, productIds: ['remera'] }).success).toBe(false);
	});
});

describe('gallery block', () => {
	const photo = {
		image: '/tenants/taller-demo/restauraciones/honda-cb750.jpg',
		alt: 'Honda CB750 Four de 1969 restaurada, vista de costado',
		title: 'Honda CB750 Four',
		body: 'La moto que cambió todo a fines de los sesenta.',
		credit: { author: 'Jane Doe', license: 'CC BY-SA 4.0', sourceUrl: 'https://commons.wikimedia.org/wiki/File:Honda_CB750.jpg' }
	};
	const gallery = {
		enabled: true,
		title: 'Restauraciones',
		lead: 'Motos con historia que vuelven a la ruta.',
		note: 'Fotos de ejemplo de motos clásicas, de Wikimedia Commons; pronto, los trabajos del taller.',
		items: [photo, { image: `media:${org}/${sha}.jpg`, alt: 'Café racer', title: 'Café racer' }]
	};

	it('accepts the gallery seeded for Taller Demo, with credits and optional texts', () => {
		const parsed = parseCmsBlock('gallery', gallery);
		expect(parsed.success).toBe(true);
		expect(parsed.success && parsed.data).toMatchObject({ items: [{ credit: photo.credit }, { title: 'Café racer', credit: null }] });
		expect(parseCmsBlock('gallery', { enabled: false, title: 'Restauraciones', items: [photo] }).success).toBe(true);
	});

	it('requires a description of every photo and credits linked over https', () => {
		expect(parseCmsBlock('gallery', { ...gallery, items: [{ ...photo, alt: '' }] }).success).toBe(false);
		const { alt: _alt, ...withoutAlt } = photo;
		expect(parseCmsBlock('gallery', { ...gallery, items: [withoutAlt] }).success).toBe(false);
		const insecure = parseCmsBlock('gallery', { ...gallery, items: [{ ...photo, credit: { ...photo.credit, sourceUrl: 'http://commons.wikimedia.org/wiki/File:x.jpg' } }] });
		expect(insecure.success).toBe(false);
		expect(!insecure.success && insecure.issues[0]!.path).toBe('items.0.credit.sourceUrl');
		expect(parseCmsBlock('gallery', { ...gallery, items: [{ ...photo, credit: { ...photo.credit, sourceUrl: 'javascript:alert(1)' } }] }).success).toBe(false);
		expect(parseCmsBlock('gallery', { ...gallery, items: [{ ...photo, credit: { ...photo.credit, author: '' } }] }).success).toBe(false);
		expect(parseCmsBlock('gallery', { ...gallery, items: [{ ...photo, image: 'http://evil.test/x.jpg' }] }).success).toBe(false);
	});

	it('keeps the home teaser and the menu link off unless the organization turns them on', () => {
		const parsed = parseCmsBlock('gallery', gallery);
		expect(parsed.success && parsed.data).toMatchObject({ showOnHome: false, showInMenu: false });
		const shown = parseCmsBlock('gallery', { ...gallery, showOnHome: true, showInMenu: true });
		expect(shown.success && shown.data).toMatchObject({ enabled: true, showOnHome: true, showInMenu: true });
		const invalid = parseCmsBlock('gallery', { ...gallery, showInMenu: 'yes' });
		expect(!invalid.success && invalid.issues[0]!.path).toBe('showInMenu');
	});

	it('holds between one and twelve photos', () => {
		expect(parseCmsBlock('gallery', { ...gallery, items: [] }).success).toBe(false);
		expect(parseCmsBlock('gallery', { ...gallery, items: Array(12).fill(photo) }).success).toBe(true);
		expect(parseCmsBlock('gallery', { ...gallery, items: Array(13).fill(photo) }).success).toBe(false);
	});

	it('lists uploaded photos so the API can check they belong to the organization', () => {
		expect(collectMediaRefs(gallery)).toEqual([`${org}/${sha}.jpg`]);
	});
});

describe('legal versions', () => {
	it('publishes a legal text only under a new version, so consents keep meaning what was shown', () => {
		expect(checkLegalVersion(null, '2026-10')).toEqual({ ok: true });
		expect(checkLegalVersion('2026-10', '2026-11')).toEqual({ ok: true });
		expect(checkLegalVersion('2026-10', '2026-10')).toEqual({ ok: false, reason: 'version_unchanged' });
		expect(checkLegalVersion(null, 'pending')).toEqual({ ok: false, reason: 'version_reserved' });
	});

	it('never reuses an earlier version for different text, but lets the same text come back', () => {
		expect(checkLegalVersion('2026-11', '2026-10', { usedForOtherText: true })).toEqual({ ok: false, reason: 'version_used' });
		expect(checkLegalVersion('2026-11', '2026-10', { usedForOtherText: false })).toEqual({ ok: true });
	});
});

describe('media', () => {
	const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
	const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
	const webp = new Uint8Array([...'RIFF'].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [...'WEBP'].map((c) => c.charCodeAt(0))));
	const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

	it('recognizes images by their bytes, not by the declared type', () => {
		expect(sniffImage(jpeg)).toEqual({ contentType: 'image/jpeg', extension: 'jpg' });
		expect(sniffImage(png)).toEqual({ contentType: 'image/png', extension: 'png' });
		expect(sniffImage(webp)).toEqual({ contentType: 'image/webp', extension: 'webp' });
		expect(sniffImage(svg)).toBeNull();
		expect(sniffImage(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeNull();
		expect(sniffImage(new Uint8Array())).toBeNull();
	});

	it('caps uploads at 2 MB', () => {
		expect(MEDIA_MAX_BYTES).toBe(2 * 1024 * 1024);
	});

	it('stores media under the organization, addressed by content', () => {
		expect(mediaStoragePath(org, sha, 'jpg')).toBe(`${org}/${sha}.jpg`);
		expect(() => mediaStoragePath('../other', sha, 'jpg')).toThrow();
		expect(() => mediaStoragePath(org, 'abc', 'jpg')).toThrow();
	});

	it('finds and resolves media references anywhere in a block', () => {
		const ref = `media:${org}/${sha}.webp`;
		const content = { logo: ref, nested: [{ image: ref }, { image: '/tenants/x.jpg' }], text: 'media: no es una referencia' };
		expect(parseCmsBlock('brand', { logo: ref, logoAlt: 'Logo', tagline: 'Hola' }).success).toBe(true);
		expect(parseCmsBlock('brand', { logo: `media:${org}/../x.webp`, logoAlt: 'Logo', tagline: 'Hola' }).success).toBe(false);
		expect(collectMediaRefs(content)).toEqual([`${org}/${sha}.webp`]);
		expect(resolveMediaRefs(content, (path) => `https://cdn.test/${path}`)).toEqual({
			logo: `https://cdn.test/${org}/${sha}.webp`,
			nested: [{ image: `https://cdn.test/${org}/${sha}.webp` }, { image: '/tenants/x.jpg' }],
			text: 'media: no es una referencia'
		});
	});
});

describe('FAQs', () => {
	it('validates question and answer', () => {
		expect(faqInputSchema.safeParse({ question: '¿Cómo participo?', answer: 'Comprando un producto de la tienda.' }).success).toBe(true);
		expect(faqInputSchema.safeParse({ question: '¿?', answer: 'Comprando un producto.' }).success).toBe(false);
		expect(faqInputSchema.safeParse({ question: '¿Cómo participo?', answer: 'x'.repeat(2001) }).success).toBe(false);
	});
});
