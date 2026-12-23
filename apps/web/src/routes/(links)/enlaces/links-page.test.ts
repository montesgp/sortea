import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import type { SiteData } from '#lib/server/types.js';
import LinksPage from './+page.svelte';

// odd/tasks/link-page.md S1, S2: /enlaces gathers every channel of the organization on one
// page outside the site header and footer: logo, name, subtitle and one button per link it
// has, "Participá del sorteo" first and highlighted, then the owner's order.

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const full: SiteData = {
	organization: { name: 'Taller Demo', slug: 'taller-demo', locale: 'es-AR', timezone: 'America/Argentina/Buenos_Aires', currency: 'ARS' },
	theme: { css: '', defaultMode: 'dark' },
	content: { brand: { logo: '/tenants/taller-demo/logo.png', logoAlt: 'Taller Demo', tagline: 'Motos clásicas', linksSubtitle: 'Restauramos motos y te contamos su historia.' } },
	contact: { whatsapp: '5491123456789', mapsUrl: 'https://maps.app.goo.gl/tallerdemo' },
	social: {
		facebook: 'https://www.facebook.com/tallerdemo.ejemplo',
		youtubeShorts: 'https://www.youtube.com/@TallerDemoEjemplo/shorts',
		youtube: 'https://www.youtube.com/@TallerDemoEjemplo',
		tiktok: 'https://www.tiktok.com/@tallerdemo.ejemplo',
		instagram: 'https://www.instagram.com/tallerdemo.ejemplo/'
	},
	delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 },
	legal: { termsVersion: '1', privacyVersion: '1' },
	faqs: [],
	complianceDemo: false,
	closingCampaign: { slug: 'moto', title: 'Moto 0 km', closesAt: '2026-12-01T12:00:00.000Z' },
	serverTime: '2026-11-16T12:00:00.000Z'
};

const page = (site: SiteData) => render(LinksPage, { props: { data: { site, origin: 'https://taller.example', mode: 'dark', cartCount: 0, simulator: false } } as never });
/** The buttons of the link list, without the legal link below it. */
const anchors = (page: string) =>
	[...(/<ul class="links[^"]*">([\s\S]*?)<\/ul>/.exec(page)?.[1] ?? '').matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map((match) => ({ attributes: match[1]!, href: /href="([^"]*)"/.exec(match[1]!)?.[1], label: text(match[2]!) }));

describe('link page (S1, S2)', () => {
	it('shows the logo, the name as the only heading and the subtitle, with a matching title and description', () => {
		const { body, head } = page(full);
		expect([...body.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((match) => text(match[1]!))).toEqual(['Taller Demo']);
		// The name follows as the heading, so the logo is decorative.
		expect(body).toMatch(/<img src="\/tenants\/taller-demo\/logo-180\.png" alt=""/);
		expect(text(body)).toContain('Restauramos motos y te contamos su historia.');
		expect(head).toContain('<title>Enlaces | Taller Demo</title>');
		expect(head).toContain('<meta name="description" content="Restauramos motos y te contamos su historia."');
	});

	// S8 changed the default order of T1: the networks first, then Cómo llegar, WhatsApp and Sitio web last.
	it('lists every link in the default order, the raffle first and highlighted with the campaign closing first, and no badge', () => {
		const links = anchors(page(full).body);
		expect(links.map((link) => [link.label, link.href])).toEqual([
			['Participá del sorteo Moto 0 km', '/tienda'],
			['Facebook', full.social.facebook],
			['Instagram', full.social.instagram],
			['YouTube', full.social.youtube],
			['YouTube Shorts', full.social.youtubeShorts],
			['TikTok', full.social.tiktok],
			['Cómo llegar', full.contact.mapsUrl],
			['WhatsApp', 'https://wa.me/5491123456789?text=Hola%2C%20vengo%20desde%20la%20web'],
			['Sitio web', '/']
		]);
		expect(links[0]!.attributes).toMatch(/class="[^"]*\bprimary\b/);
		expect(links.slice(1).every((link) => !/\bprimary\b/.test(link.attributes))).toBe(true);
		expect(page(full).body).not.toContain('class="badge');
	});

	it('opens external links in a new tab without the opener, and the site pages in place', () => {
		const links = anchors(page(full).body);
		for (const link of links) {
			const external = link.href!.startsWith('https://');
			expect(link.attributes.includes('target="_blank"'), link.label).toBe(external);
			expect(link.attributes.includes('rel="noopener noreferrer"'), link.label).toBe(external);
		}
	});

	it('hides the links the organization does not have and falls back to the tagline', () => {
		const site: SiteData = { ...full, content: { brand: { logo: null, logoAlt: 'Taller Demo', tagline: 'Motos clásicas' } }, contact: {}, social: { youtube: full.social.youtube }, closingCampaign: null };
		const { body, head } = page(site);
		expect(anchors(body).map((link) => link.label)).toEqual(['Participá del sorteo', 'YouTube', 'Sitio web']);
		expect(body).not.toContain('<img');
		expect(text(body)).toContain('Motos clásicas');
		expect(head).toContain('<meta name="description" content="Motos clásicas"');
		// An empty subtitle also falls back to the tagline.
		const empty = page({ ...site, content: { brand: { logo: null, logoAlt: 'Taller Demo', tagline: 'Motos clásicas', linksSubtitle: null } } }).body;
		expect(text(empty)).toContain('Motos clásicas');
	});

	it('stays outside the site header, footer and floating WhatsApp button', () => {
		const html = page(full).body;
		expect(html).not.toContain('<header');
		expect(html).not.toContain('<footer');
		expect(html).not.toContain('class="whatsapp"');
		expect(html).toContain('id="contenido"');
		// Res. 424/2020: the withdrawal button stays reachable from this public page too.
		expect(html).toMatch(/<a href="\/arrepentimiento"[^>]*>Botón de arrepentimiento<\/a>/);
	});
});

describe('featured link and owner order (S7, S8)', () => {
	const withLinks = (links: NonNullable<SiteData['content']['links']>, site: SiteData = full): SiteData => ({ ...site, content: { ...site.content, links } });
	/** The badge's text and the label of the link right after it, in document order. */
	const badgeAndNext = (html: string) => {
		const match = /<p class="badge[^"]*"[^>]*>([\s\S]*?)<\/p>[\s\S]*?<a ([^>]*)>([\s\S]*?)<\/a>/.exec(html);
		return match ? { badge: text(match[1]!), attributes: match[2]!, label: text(match[3]!) } : null;
	};

	it('shows the featured link first and highlighted, with its badge as visible text above it', () => {
		const html = page(withLinks({ featured: 'raffle', badge: 'Sorteo en curso', order: ['facebook', 'raffle', 'instagram'] })).body;
		const links = anchors(html);
		expect(links[0]!.label).toBe('Participá del sorteo Moto 0 km');
		expect(links[0]!.attributes).toMatch(/class="[^"]*\bprimary\b/);
		expect(badgeAndNext(html)).toMatchObject({ badge: 'Sorteo en curso', label: 'Participá del sorteo Moto 0 km' });
		// The badge is inside the list, above the featured button and before every other link.
		expect(html.indexOf('class="badge')).toBeLessThan(html.indexOf('href="https://www.facebook.com'));
	});

	// odd/tasks/enlaces-via-sorteo.md S3: a blinking light on the badge, decorative, before its text.
	it('lights the badge with a blinking dot that screen readers skip', () => {
		const html = page(withLinks({ featured: 'raffle', badge: 'Sorteo en curso', order: [] })).body;
		const badge = /<p class="badge[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '';
		expect(badge).toMatch(/^\s*(?:<!--[^>]*-->)?\s*<span class="light[^"]*" aria-hidden="true"><\/span>/);
		expect(text(badge)).toBe('Sorteo en curso');
	});

	it('follows the owner order for the rest, appending the channels the order misses', () => {
		const links = anchors(page(withLinks({ featured: 'raffle', badge: null, order: ['whatsapp', 'site', 'tiktok', 'raffle'] })).body);
		expect(links.map((link) => link.label)).toEqual([
			'Participá del sorteo Moto 0 km',
			'WhatsApp',
			'Sitio web',
			'TikTok',
			'Facebook',
			'Instagram',
			'YouTube',
			'YouTube Shorts',
			'Cómo llegar'
		]);
	});

	it('features another channel, leaving the raffle in the order with its campaign line', () => {
		const html = page(withLinks({ featured: 'instagram', badge: 'Nuevo video', order: ['raffle', 'facebook'] })).body;
		const links = anchors(html);
		expect(links.slice(0, 3).map((link) => link.label)).toEqual(['Instagram', 'Participá del sorteo Moto 0 km', 'Facebook']);
		expect(links[0]!.attributes).toMatch(/class="[^"]*\bprimary\b/);
		expect(links.slice(1).every((link) => !/\bprimary\b/.test(link.attributes))).toBe(true);
		expect(badgeAndNext(html)).toMatchObject({ badge: 'Nuevo video', label: 'Instagram' });
	});

	it('skips a featured channel the organization does not have, and then its badge', () => {
		const html = page(withLinks({ featured: 'tiktok', badge: 'Mirá el último video', order: ['facebook'] }, { ...full, social: { facebook: full.social.facebook } })).body;
		const links = anchors(html);
		expect(links.map((link) => link.label)).toEqual(['Facebook', 'Participá del sorteo Moto 0 km', 'Cómo llegar', 'WhatsApp', 'Sitio web']);
		expect(links.every((link) => !/\bprimary\b/.test(link.attributes))).toBe(true);
		expect(html).not.toContain('class="badge');
		expect(text(html)).not.toContain('Mirá el último video');
	});

	it('features nothing when the owner chose "Ninguno"', () => {
		const html = page(withLinks({ featured: null, badge: 'Sorteo en curso', order: [] })).body;
		expect(anchors(html)[0]!.label).toBe('Participá del sorteo Moto 0 km');
		expect(anchors(html).every((link) => !/\bprimary\b/.test(link.attributes))).toBe(true);
		expect(html).not.toContain('class="badge');
	});
});

// odd/tasks/link-page.md S9: a shared /enlaces link shows the page's own title, its subtitle and
// the `links` block image, else the site's SEO image; previews need absolute addresses.
describe('link preview (S9)', () => {
	const meta = (head: string, property: string) => new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)"`).exec(head)?.[1];
	const seo = { title: 'Taller Demo', description: 'Motos clásicas', image: '/tenants/taller-demo/seo.jpg' };

	it('shows the page title, the subtitle, the clean /enlaces address and the links image as absolute addresses', () => {
		const { head } = page({ ...full, content: { ...full.content, seo, links: { featured: 'raffle', badge: null, order: [], image: '/tenants/taller-demo/enlaces.png' } } });
		expect(meta(head, 'og:title')).toBe('Enlaces | Taller Demo');
		expect(meta(head, 'og:description')).toBe('Restauramos motos y te contamos su historia.');
		expect(meta(head, 'og:url')).toBe('https://taller.example/enlaces');
		expect(meta(head, 'og:image')).toBe('https://taller.example/tenants/taller-demo/enlaces.png');
		expect(meta(head, 'og:site_name')).toBe('Taller Demo');
		expect(meta(head, 'twitter:card')).toBe('summary_large_image');
	});

	it('keeps an https image, such as a library image, as it is', () => {
		const { head } = page({ ...full, content: { ...full.content, links: { featured: 'raffle', badge: null, order: [], image: 'https://media.example/org/enlaces.jpg' } } });
		expect(meta(head, 'og:image')).toBe('https://media.example/org/enlaces.jpg');
	});

	it("falls back to the site's SEO image, also for a links block saved before the image existed", () => {
		const { head } = page({ ...full, content: { ...full.content, seo, links: { featured: 'raffle', badge: null, order: [] } } });
		expect(meta(head, 'og:image')).toBe('https://taller.example/tenants/taller-demo/seo.jpg');
		expect(meta(page({ ...full, content: { ...full.content, seo } }).head, 'og:image')).toBe('https://taller.example/tenants/taller-demo/seo.jpg');
	});

	it('has no image without either, and describes the page with the tagline or the name', () => {
		const tagline = page({ ...full, content: { brand: { logo: null, logoAlt: 'Taller Demo', tagline: 'Motos clásicas' } } }).head;
		expect(tagline).not.toContain('og:image');
		expect(meta(tagline, 'twitter:card')).toBe('summary');
		expect(meta(tagline, 'og:description')).toBe('Motos clásicas');
		expect(meta(page({ ...full, content: {} }).head, 'og:description')).toBe('Taller Demo');
	});
});

// odd/tasks/enlaces-via-sorteo.md S4: without a campaign taking participations (closed, not open yet or
// without coupons), /enlaces hides the raffle button and its badge; the next channel takes the featured place.
describe('the raffle link without a campaign taking participations (enlaces-via-sorteo S4)', () => {
	const closed = (links: NonNullable<SiteData['content']['links']>): SiteData => ({ ...full, content: { ...full.content, links }, closingCampaign: null, raffleOpen: false });

	it('hides the raffle button and the badge, and features the next channel without the badge', () => {
		const html = page(closed({ featured: 'raffle', badge: 'Sorteo en curso', order: ['raffle', 'instagram', 'facebook'] })).body;
		const links = anchors(html);
		expect(links.map((link) => link.label)).not.toContain('Participá del sorteo');
		expect(html).not.toContain('class="badge');
		expect(html).not.toContain('href="/tienda"');
		expect(links[0]).toMatchObject({ label: 'Instagram' });
		expect(links[0]!.attributes).toMatch(/class="[^"]*\bprimary\b/);
		expect(links.slice(1).every((link) => /\bsecondary\b/.test(link.attributes))).toBe(true);
		expect(links[1]).toMatchObject({ label: 'Facebook' });
	});

	it('keeps another featured channel and its badge, without the raffle button', () => {
		const links = anchors(page(closed({ featured: 'instagram', badge: 'Nuevo video', order: ['raffle', 'instagram'] })).body);
		expect(links[0]).toMatchObject({ label: 'Instagram' });
		expect(links.map((link) => link.label)).not.toContain('Participá del sorteo');
	});

	it('shows the raffle as before while a campaign takes participations, or when the API does not say', () => {
		for (const raffleOpen of [true, undefined]) {
			const html = page({ ...full, content: { ...full.content, links: { featured: 'raffle', badge: 'Sorteo en curso', order: [] } }, raffleOpen }).body;
			expect(anchors(html)[0]).toMatchObject({ label: 'Participá del sorteo Moto 0 km' });
			expect(html).toContain('class="badge');
		}
	});
});

// Owner, 2026-11-29 (odd/tasks/checkout-insights.md L11): the platform credit at the very end of /enlaces too.
describe('the platform credit (L11)', () => {
	it('closes the page with the credit, after the withdrawal link, linked to Incoders in a new tab', () => {
		const html = page(full).body;
		const credit = /<p class="credit[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(html);
		expect(text(credit?.[1] ?? '')).toBe(`© ${new Date().getFullYear()} Engineered by Incoders — All rights reserved.`);
		expect(credit?.[1]).toMatch(/<a [^>]*href="https:\/\/www\.incoders\.com\.ar"[^>]*target="_blank"[^>]*rel="noopener"/);
		expect(html.indexOf('Botón de arrepentimiento')).toBeLessThan(html.indexOf('class="credit'));
	});
});
