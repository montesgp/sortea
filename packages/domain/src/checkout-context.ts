import { z } from 'zod';

/**
 * How a buyer reached the payment (odd/tasks/checkout-insights.md S2, ADR 0028): recorded with every
 * new order, shown collapsed to platform admins only. The web sends the page, the referring host, the
 * seconds on the page and the browser's user agent; the API adds the address and its approximate
 * location. Each field is checked on its own and a malformed one is dropped, so a context never fails
 * a checkout.
 */
export const checkoutPages = ['enlaces', 'sorteo', 'checkout'] as const;
export type CheckoutPage = (typeof checkoutPages)[number];
export const checkoutPageLabels: Record<CheckoutPage, string> = { enlaces: '/enlaces', sorteo: '/sorteo', checkout: 'Checkout del carrito' };

/** The apps whose in-app browser opened the page, as the user agent tells; null is a plain browser. */
export const inAppApps = ['instagram', 'facebook', 'messenger', 'tiktok', 'whatsapp', 'other'] as const;
export type InAppApp = (typeof inAppApps)[number];
export const inAppLabels: Record<InAppApp, string> = {
	instagram: 'Instagram',
	facebook: 'Facebook',
	messenger: 'Messenger',
	tiktok: 'TikTok',
	whatsapp: 'WhatsApp',
	other: 'Otra app'
};

export const deviceTypes = ['mobile', 'tablet', 'desktop'] as const;
export type DeviceType = (typeof deviceTypes)[number];
export const deviceTypeLabels: Record<DeviceType, string> = { mobile: 'Celular', tablet: 'Tablet', desktop: 'Computadora' };

/** The longest user agent kept. */
export const USER_AGENT_MAX = 512;
/** Seconds on the page are bounded to a day: a tab left open longer says nothing more. */
export const SECONDS_ON_PAGE_MAX = 86_400;

/** A host as `URL.host` gives it: labels, an optional port, nothing else. */
const HOST = /^(?=.{1,253}(:\d{1,5})?$)[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/;

/** A field that is dropped (null) when missing or malformed, without failing the rest. */
function dropped<T extends z.ZodType>(schema: T) {
	return schema
		.nullish()
		.catch(null)
		.transform((value) => (value ?? null) as z.output<T> | null);
}

export const checkoutContextInputSchema = z.object({
	page: z.enum(checkoutPages),
	referrerHost: dropped(z.string().trim().toLowerCase().regex(HOST)),
	secondsOnPage: dropped(z.number().int().min(0).max(SECONDS_ON_PAGE_MAX)),
	userAgent: dropped(z.string().transform((value) => value.slice(0, USER_AGENT_MAX)))
});
export type CheckoutContextInput = z.infer<typeof checkoutContextInputSchema>;

/** The status Mercado Pago puts in the return address (`status` or `collection_status`); anything else is dropped. */
export const returnStatusSchema = dropped(z.string().trim().regex(/^[a-z_]{1,40}$/));

/** What the order detail shows a platform admin (S2). The address and the city are erased after 90 days (S4). */
export interface CheckoutContextView {
	page: CheckoutPage;
	referrerHost: string | null;
	userAgent: string | null;
	inApp: InAppApp | null;
	browser: string | null;
	device: DeviceType | null;
	os: string | null;
	ipAddress: string | null;
	country: string | null;
	region: string | null;
	city: string | null;
	secondsOnPage: number | null;
	returnedAt: string | null;
	returnStatus: string | null;
	returnCount: number;
	/** Returns to /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md S2). */
	pickerReturns: number;
	createdAt: string;
}
