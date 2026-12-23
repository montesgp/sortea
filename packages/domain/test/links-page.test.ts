import { describe, expect, it } from 'vitest';
import { checkoutLoaderOf, cmsBlockKeys, defaultLinkOrder, linkChannelOrder, linkChannels, orderLinkChannels, parseCmsBlock, raffleCheckoutOf } from '../src';

// odd/tasks/link-page.md S7, S8: the `links` block chooses the featured link of /enlaces, the
// short badge above it, and the order of the rest; a channel missing from a stored order is
// appended in the default order, so a new channel never disappears.

describe('links block (S7, S8)', () => {
	it('is an editable CMS block over a fixed set of channels with a default order', () => {
		expect(cmsBlockKeys).toContain('links');
		expect(linkChannels).toEqual(['raffle', 'site', 'instagram', 'facebook', 'tiktok', 'youtube', 'youtubeShorts', 'maps', 'whatsapp']);
		expect(defaultLinkOrder).toEqual(['raffle', 'facebook', 'instagram', 'youtube', 'youtubeShorts', 'tiktok', 'maps', 'whatsapp', 'site']);
	});

	it('defaults to the raffle featured, no badge and the default order', () => {
		const parsed = parseCmsBlock('links', {});
		expect(parsed).toEqual({ success: true, data: { featured: 'raffle', badge: null, order: defaultLinkOrder, image: null, raffleCheckout: { mode: 'shop' }, checkoutLoader: 'simple' } });
	});

	it('keeps an owner order, no featured link and a trimmed badge; an empty badge is none', () => {
		const order = ['facebook', 'instagram', 'raffle'];
		expect(parseCmsBlock('links', { featured: null, badge: ' Sorteo en curso ', order })).toEqual({
			success: true,
			data: { featured: null, badge: 'Sorteo en curso', order, image: null, raffleCheckout: { mode: 'shop' }, checkoutLoader: 'simple' }
		});
		expect(parseCmsBlock('links', { badge: '' })).toMatchObject({ success: true, data: { badge: null } });
		expect(parseCmsBlock('links', { badge: 'x'.repeat(40) }).success).toBe(true);
	});

	it('refuses duplicate or unknown channels and a badge over 40 characters, in Spanish', () => {
		expect(parseCmsBlock('links', { order: ['facebook', 'instagram', 'facebook'] })).toEqual({
			success: false,
			issues: [{ path: 'order', message: 'Cada canal va una sola vez en el orden' }]
		});
		expect(parseCmsBlock('links', { order: ['facebook', 'twitter'] })).toEqual({ success: false, issues: [{ path: 'order.1', message: 'Canal desconocido' }] });
		expect(parseCmsBlock('links', { featured: 'twitter' })).toEqual({ success: false, issues: [{ path: 'featured', message: 'Canal desconocido' }] });
		const long = parseCmsBlock('links', { badge: 'x'.repeat(41) });
		expect(long).toEqual({ success: false, issues: [{ path: 'badge', message: 'Usá hasta 40 caracteres' }] });
	});
});

// odd/tasks/direct-raffle-checkout.md S3, S10: the raffle link goes to the shop unless the owner
// turns on the direct payment of one product; content saved before the setting keeps the shop.
describe('links block raffle checkout (direct-raffle-checkout S3, S10)', () => {
	const variantId = '6d7dd2a3-a2df-4317-b721-6987bb033aec';

	it('goes to the shop when the setting is absent', () => {
		expect(parseCmsBlock('links', { featured: 'raffle', badge: null, order: [...defaultLinkOrder], image: null })).toMatchObject({ success: true, data: { raffleCheckout: { mode: 'shop' } } });
		expect(raffleCheckoutOf(undefined)).toEqual({ mode: 'shop' });
		expect(raffleCheckoutOf({ featured: 'raffle' })).toEqual({ mode: 'shop' });
	});

	it('keeps the direct payment of one product, and nothing else from the client', () => {
		const parsed = parseCmsBlock('links', { raffleCheckout: { mode: 'direct', variantId, priceMinor: 1 } });
		expect(parsed).toMatchObject({ success: true, data: { raffleCheckout: { mode: 'direct', variantId } } });
		expect(parsed.success && parsed.data.raffleCheckout).toEqual({ mode: 'direct', variantId });
		expect(raffleCheckoutOf({ raffleCheckout: { mode: 'direct', variantId } })).toEqual({ mode: 'direct', variantId });
	});

	it('refuses a direct payment without a product and an unknown mode, in Spanish', () => {
		expect(parseCmsBlock('links', { raffleCheckout: { mode: 'direct' } })).toEqual({
			success: false,
			issues: [{ path: 'raffleCheckout.variantId', message: 'Elegí el producto del pago directo' }]
		});
		expect(parseCmsBlock('links', { raffleCheckout: { mode: 'direct', variantId: 'sticker' } })).toEqual({
			success: false,
			issues: [{ path: 'raffleCheckout.variantId', message: 'Elegí el producto del pago directo' }]
		});
		const unknown = parseCmsBlock('links', { raffleCheckout: { mode: 'cart' } });
		expect(unknown.success ? [] : unknown.issues.map((issue) => issue.path)).toEqual(['raffleCheckout.mode']);
	});

	it('reads stored content it did not validate as the shop unless it is a well formed direct payment', () => {
		expect(raffleCheckoutOf({ raffleCheckout: { mode: 'direct' } } as never)).toEqual({ mode: 'shop' });
		expect(raffleCheckoutOf({ raffleCheckout: 'direct' } as never)).toEqual({ mode: 'shop' });
	});

	// odd/tasks/enlaces-via-sorteo.md S1: the direct payment can go through /sorteo to pick the chances first.
	it('keeps a direct payment through /sorteo, and reads one without the choice as straight to Mercado Pago', () => {
		const parsed = parseCmsBlock('links', { raffleCheckout: { mode: 'direct', variantId, via: 'sorteo' } });
		expect(parsed.success && parsed.data.raffleCheckout).toEqual({ mode: 'direct', variantId, via: 'sorteo' });
		expect(raffleCheckoutOf({ raffleCheckout: { mode: 'direct', variantId, via: 'sorteo' } })).toEqual({ mode: 'direct', variantId, via: 'sorteo' });
		expect(raffleCheckoutOf({ raffleCheckout: { mode: 'direct', variantId, via: 'payment' } })).toEqual({ mode: 'direct', variantId, via: 'payment' });
		const unknown = parseCmsBlock('links', { raffleCheckout: { mode: 'direct', variantId, via: 'cart' } });
		expect(unknown).toEqual({ success: false, issues: [{ path: 'raffleCheckout.via', message: 'Destino desconocido' }] });
		expect(raffleCheckoutOf({ raffleCheckout: { mode: 'direct', variantId, via: 'cart' } } as never)).toEqual({ mode: 'shop' });
	});
});

// odd/tasks/checkout-loader.md S2: the animation on the way to Mercado Pago is a setting of the link
// page, not a client's code; content saved before it shows the simple one.
describe('links block checkout loader (checkout-loader S2)', () => {
	it('is the simple loader when the setting is absent', () => {
		expect(parseCmsBlock('links', { featured: 'raffle', badge: null, order: [...defaultLinkOrder], image: null })).toMatchObject({ success: true, data: { checkoutLoader: 'simple' } });
		expect(checkoutLoaderOf(undefined)).toBe('simple');
		expect(checkoutLoaderOf({ featured: 'raffle' })).toBe('simple');
	});

	it('keeps the engine animation', () => {
		expect(parseCmsBlock('links', { checkoutLoader: 'engine' })).toMatchObject({ success: true, data: { checkoutLoader: 'engine' } });
		expect(checkoutLoaderOf({ checkoutLoader: 'engine' })).toBe('engine');
	});

	it('refuses an unknown animation in Spanish, and reads one it did not validate as the simple loader', () => {
		expect(parseCmsBlock('links', { checkoutLoader: 'turbo' })).toEqual({ success: false, issues: [{ path: 'checkoutLoader', message: 'Animación desconocida' }] });
		expect(checkoutLoaderOf({ checkoutLoader: 'turbo' } as never)).toBe('simple');
	});
});

// S9: what a shared /enlaces link shows, with the same image rules as every block.
describe('links block preview image (S9)', () => {
	it('takes a library image, a path on the same site or an https address', () => {
		for (const image of ['media:7c1e0a9e-2f2b-4d7a-9c39-1b8f0f7c2a10/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.png', '/tenants/taller-demo/enlaces.png', 'https://cdn.example.com/enlaces.jpg']) {
			expect(parseCmsBlock('links', { image }), image).toMatchObject({ success: true, data: { image } });
		}
	});

	it('refuses an http address, another host through //, a video and text that is no image', () => {
		for (const image of ['http://cdn.example.com/enlaces.jpg', '//cdn.example.com/enlaces.jpg', 'media:7c1e0a9e-2f2b-4d7a-9c39-1b8f0f7c2a10/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.mp4', 'enlaces']) {
			const parsed = parseCmsBlock('links', { image });
			expect(parsed.success, image).toBe(false);
			expect(parsed.success ? [] : parsed.issues.map((issue) => issue.path), image).toEqual(['image']);
		}
	});
});

describe('orderLinkChannels (S7, S8)', () => {
	it('features the raffle with no badge and the default order without the block', () => {
		expect(orderLinkChannels(undefined)).toEqual({ featured: 'raffle', badge: null, rest: defaultLinkOrder.filter((channel) => channel !== 'raffle') });
	});

	it('follows the stored order and appends the channels it misses in the default order', () => {
		const ordered = orderLinkChannels({ featured: 'raffle', badge: 'Sorteo en curso', order: ['whatsapp', 'raffle', 'site', 'tiktok'] });
		expect(ordered).toEqual({ featured: 'raffle', badge: 'Sorteo en curso', rest: ['whatsapp', 'site', 'tiktok', 'facebook', 'instagram', 'youtube', 'youtubeShorts', 'maps'] });
	});

	it('features any channel, or none, and then shows no badge', () => {
		expect(orderLinkChannels({ featured: 'instagram', badge: 'Nuevo video', order: [...defaultLinkOrder] })).toEqual({
			featured: 'instagram',
			badge: 'Nuevo video',
			rest: ['raffle', 'facebook', 'youtube', 'youtubeShorts', 'tiktok', 'maps', 'whatsapp', 'site']
		});
		expect(orderLinkChannels({ featured: null, badge: 'Sorteo en curso', order: [] })).toEqual({ featured: null, badge: null, rest: defaultLinkOrder });
	});

	it('ignores unknown and repeated channels in content it did not validate', () => {
		const content = { featured: 'twitter', badge: '  ', order: ['site', 'twitter', 'site'] } as never;
		expect(orderLinkChannels(content)).toEqual({ featured: 'raffle', badge: null, rest: ['site', 'facebook', 'instagram', 'youtube', 'youtubeShorts', 'tiktok', 'maps', 'whatsapp'] });
	});

	it('gives the full order for the editor', () => {
		expect(linkChannelOrder(['site'])).toEqual(['site', 'raffle', 'facebook', 'instagram', 'youtube', 'youtubeShorts', 'tiktok', 'maps', 'whatsapp']);
		expect(linkChannelOrder(undefined)).toEqual(defaultLinkOrder);
	});
});
