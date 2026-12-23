import { readFileSync } from 'node:fs';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import CheckoutLoader from './CheckoutLoader.svelte';

// odd/tasks/checkout-loader.md S1-S3: while the browser goes to Mercado Pago, a full-screen loader in the
// theme colors keeps the buyer on the page: the engine (piston, combustion chamber filling, spark) or a
// quiet spinner, both over a fuel gauge that never claims to be full. Screen readers hear the headline.

const text = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const message = 'Preparando tu pago en Mercado Pago';
const detail = 'No cierres esta página: en unos segundos se abre el pago.';
const loader = (props: Record<string, unknown>) => render(CheckoutLoader, { props: { message, detail, ...props } as never }).body;
const region = (html: string) => /<div class="checkout-loader[^"]*"[^>]*>/.exec(html)?.[0] ?? '';

describe('checkout loader (S1, S3)', () => {
	it('is a polite live region that stays empty until it is active', () => {
		const html = loader({ variant: 'engine', active: false });
		expect(region(html)).toContain('role="status"');
		expect(region(html)).toContain('aria-live="polite"');
		expect(text(html)).toBe('');
		expect(html).not.toContain('<svg');
	});

	it('shows the engine, the headline, the line and the fuel gauge when active', () => {
		const html = loader({ variant: 'engine', active: true });
		expect(region(html)).toContain('data-variant="engine"');
		expect(text(html)).toBe(`${message} ${detail}`);
		// The drawing and the gauge are decoration: the words carry the meaning.
		expect(html).toMatch(/<svg class="engine[^"]*"[^>]*aria-hidden="true"/);
		for (const part of ['class="piston', 'class="rod', 'class="crank', 'class="fuel', 'class="spark']) expect(html, part).toContain(part);
		expect(html).toMatch(/<div class="gauge[^"]*"[^>]*aria-hidden="true"/);
		expect(html).not.toContain('class="spinner');
	});

	it('shows a quiet spinner over the same gauge in the simple variant', () => {
		const html = loader({ variant: 'simple', active: true });
		expect(region(html)).toContain('data-variant="simple"');
		expect(text(html)).toBe(`${message} ${detail}`);
		expect(html).toContain('class="spinner');
		expect(html).toMatch(/<div class="gauge[^"]*"[^>]*aria-hidden="true"/);
		expect(html).not.toContain('class="engine');
	});

	it('uses the theme tokens and stops every animation with reduced motion, the gauge left still', () => {
		const source = readFileSync(new URL('./CheckoutLoader.svelte', import.meta.url), 'utf8');
		for (const token of ['var(--bg)', 'var(--surface)', 'var(--accent)', 'var(--text)', 'var(--font-display)']) expect(source, token).toContain(token);
		const reduced = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\t\}/.exec(source)?.[1] ?? '';
		expect(reduced).toContain('animation: none');
		expect(reduced).toMatch(/\.fill \{[^}]*transform: scaleX\(/);
		// The gauge eases towards 90 % and never claims the payment is ready.
		expect(source).toMatch(/to \{\s*transform: scaleX\(0\.9\)/);
	});
});
