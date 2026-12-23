import { z } from 'zod';
import { imageRefSchema } from './catalog-admin';

/**
 * The link page (/enlaces, odd/tasks/link-page.md S7-S9): which channel is featured at the top,
 * the short badge above it, the order of the rest and the image a shared link shows. The page shows a channel only when the
 * organization has it; the order covers every channel, so the owner orders them once.
 */

/** Every channel the link page can show. */
export const linkChannels = ['raffle', 'site', 'instagram', 'facebook', 'tiktok', 'youtube', 'youtubeShorts', 'maps', 'whatsapp'] as const;
export type LinkChannel = (typeof linkChannels)[number];

/** The owner's order (S8): the raffle, the networks, how to get there, WhatsApp and the site last. */
export const defaultLinkOrder: readonly LinkChannel[] = ['raffle', 'facebook', 'instagram', 'youtube', 'youtubeShorts', 'tiktok', 'maps', 'whatsapp', 'site'];

const channelSchema = z.enum(linkChannels, { message: 'Canal desconocido' });

/**
 * Where the raffle link of /enlaces goes (odd/tasks/direct-raffle-checkout.md S3, S10): the shop, as
 * always, or straight to Mercado Pago to pay one product. Off unless the owner turns it on; the API
 * checks on save that the product is the organization's, active, digital and gives chances.
 * With the direct payment, `via: 'sorteo'` sends the link to /sorteo to pick the chances first
 * (odd/tasks/enlaces-via-sorteo.md S1); without it, straight to Mercado Pago as before.
 */
export const raffleLinkVias = ['payment', 'sorteo'] as const;
export const raffleCheckoutSchema = z.discriminatedUnion('mode', [
	z.object({ mode: z.literal('shop') }),
	z.object({
		mode: z.literal('direct'),
		variantId: z.uuid({ message: 'Elegí el producto del pago directo' }),
		via: z.enum(raffleLinkVias, { message: 'Destino desconocido' }).optional()
	})
]);
export type RaffleCheckout = z.infer<typeof raffleCheckoutSchema>;

/**
 * What the buyer sees between the direct payment's tap and Mercado Pago (odd/tasks/checkout-loader.md S2):
 * a built-in animation the link page chooses, never a client's code; both use the organization's theme.
 */
export const checkoutLoaders = ['simple', 'engine'] as const;
export type CheckoutLoaderVariant = (typeof checkoutLoaders)[number];

export const linksBlockSchema = z.object({
	featured: channelSchema.nullable().default('raffle'),
	/** Shown above the featured link; the owner's words, never a usage figure the platform does not measure (L6). */
	badge: z
		.string()
		.trim()
		.max(40, 'Usá hasta 40 caracteres')
		.nullable()
		.default(null)
		.transform((badge) => badge || null),
	order: z
		.array(channelSchema)
		.max(linkChannels.length)
		.default([...defaultLinkOrder])
		.refine((order) => new Set(order).size === order.length, 'Cada canal va una sola vez en el orden'),
	/** What a shared /enlaces link shows (S9); without it, the site's SEO image. */
	image: imageRefSchema.nullable().default(null),
	/** Content saved before the setting existed goes to the shop. */
	raffleCheckout: raffleCheckoutSchema.default({ mode: 'shop' }),
	/** Content saved before the setting existed shows the simple loader. */
	checkoutLoader: z.enum(checkoutLoaders, { message: 'Animación desconocida' }).default('simple')
});

export type LinksContent = z.infer<typeof linksBlockSchema>;

const isLinkChannel = (value: unknown): value is LinkChannel => linkChannels.includes(value as LinkChannel);

/** Every channel once: the stored order, then the channels it misses in the default order, so a new channel never disappears. */
export function linkChannelOrder(order: readonly unknown[] | undefined): LinkChannel[] {
	const stored = (order ?? []).filter(isLinkChannel);
	return [...new Set([...stored, ...defaultLinkOrder])];
}

/** The raffle link's destination in stored content; anything but a well formed direct payment is the shop. */
export function raffleCheckoutOf(content: Partial<LinksContent> | undefined): RaffleCheckout {
	const parsed = raffleCheckoutSchema.safeParse(content?.raffleCheckout);
	return parsed.success ? parsed.data : { mode: 'shop' };
}

/** The checkout animation in stored content; anything but a known one is the simple loader. */
export function checkoutLoaderOf(content: Partial<LinksContent> | undefined): CheckoutLoaderVariant {
	return checkoutLoaders.includes(content?.checkoutLoader as CheckoutLoaderVariant) ? content!.checkoutLoader! : 'simple';
}

/** What /enlaces shows, before dropping the channels the organization does not have; without a featured link there is no badge. */
export function orderLinkChannels(content: Partial<LinksContent> | undefined): { featured: LinkChannel | null; badge: string | null; rest: LinkChannel[] } {
	const featured = content?.featured === null ? null : isLinkChannel(content?.featured) ? content.featured : 'raffle';
	const badge = (featured && typeof content?.badge === 'string' && content.badge.trim()) || null;
	return { featured, badge, rest: linkChannelOrder(content?.order).filter((channel) => channel !== featured) };
}
