import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import type { SiteData } from '#lib/server/types.js';
import SiteFooter from './SiteFooter.svelte';

// Owner, 2026-11-29 (odd/tasks/checkout-insights.md L10): the platform's credit at the end of every site,
// "© 2026 Engineered by Incoders — All rights reserved.", linked to www.incoders.com.ar.

const site = {
	organization: { name: 'Taller Demo', slug: 'taller-demo', locale: 'es-AR', timezone: 'America/Argentina/Buenos_Aires', currency: 'ARS' },
	theme: { css: '', defaultMode: 'dark' },
	content: { brand: { logo: null, logoAlt: 'Taller Demo', tagline: 'Motos clásicas' } },
	contact: { whatsapp: '5491123456789' },
	social: {},
	delivery: { pickupEnabled: true, shippingEnabled: false, shippingFeeMinor: 0 },
	legal: { termsVersion: '1', privacyVersion: '1' },
	faqs: [],
	complianceDemo: false,
	serverTime: '2026-11-29T12:00:00.000Z'
} as unknown as SiteData;

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

describe('the platform credit in the site footer', () => {
	it('closes the footer with the credit, after the organization’s legal line, linked to Incoders in a new tab', () => {
		const html = render(SiteFooter, { props: { site } }).body;
		const credit = /<p class="credit[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(html);
		const year = new Date().getFullYear();
		expect(text(credit?.[1] ?? '')).toBe(`© ${year} Engineered by Incoders — All rights reserved.`);
		const link = /<a ([^>]*)>([\s\S]*?)<\/a>/.exec(credit?.[1] ?? '');
		expect(link?.[1]).toContain('href="https://www.incoders.com.ar"');
		expect(link?.[1]).toContain('target="_blank"');
		expect(link?.[1]).toContain('rel="noopener"');
		expect(text(link?.[2] ?? '')).toBe('Incoders');
		// Last in the footer, below the organization's own legal line.
		expect(html.indexOf('Ley 25.326')).toBeLessThan(html.indexOf('class="credit'));
		expect(html.indexOf('class="credit')).toBeGreaterThan(html.lastIndexOf('<nav'));
	});
});
