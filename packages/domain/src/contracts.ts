import { z } from 'zod';
import { MAX_PER_ORDER_LIMIT } from './catalog-admin';
import { checkoutContextInputSchema, returnStatusSchema } from './checkout-context';
import { countryCodeSchema } from './geo';
import { documentTypes, payerIdentityTypes } from './identity';
import { attributionSchema } from './tracking';

/** Request contracts shared by the web BFF and the API. */
/** A line's quantity stops at the technical ceiling; the variant's "Máximo por compra" decides (S2). */
export const cartLineSchema = z.object({
	variantId: z.uuid(),
	quantity: z.number().int().min(1).max(MAX_PER_ORDER_LIMIT)
});

export const deliveryMethods = ['digital', 'pickup', 'shipping'] as const;

export const addressSchema = z.object({
	street: z.string().trim().min(3).max(120),
	city: z.string().trim().min(2).max(80),
	province: z.string().trim().min(2).max(80),
	postalCode: z.string().trim().min(3).max(10)
});

/** Shown when the phone is missing: the organization calls the winners on it (owner feedback 2026-11-10 S8). */
export const PHONE_REQUIRED = 'Ingresá tu teléfono: lo usamos para avisarte si ganás';
export const PHONE_INVALID = 'Revisá el teléfono, por ejemplo +54 9 11 2345-6789';

export const buyerSchema = z.object({
	documentType: z.enum(documentTypes),
	documentNumber: z.string().trim().min(5).max(20),
	firstName: z.string().trim().min(1).max(80),
	lastName: z.string().trim().min(1).max(80),
	email: z.email().max(160),
	/**
	 * Required on every checkout since 2026-11-10 (S8): it is how a winner is told. Orders created
	 * before keep `phone: null` in their buyer snapshot. Argentine and international formats.
	 */
	phone: z
		.string({ error: PHONE_REQUIRED })
		.trim()
		.min(1, { error: PHONE_REQUIRED, abort: true })
		.regex(/^\+?[\d\s\-()]{8,20}$/, { error: PHONE_INVALID, abort: true })
		// Separators alone would pass the format without giving a number anyone can call.
		.refine((value) => (value.match(/\d/g)?.length ?? 0) >= 8, PHONE_INVALID),
	/**
	 * Where the buyer lives, asked on every checkout; shipping goes to this city and province.
	 * The country must exist in the reference data (the API checks it) and defaults to the
	 * organization's country. Province (first-level subdivision) and city are names, chosen
	 * from the suggestions or typed by hand (S6, S7, ADR 0012).
	 */
	country: countryCodeSchema.optional(),
	province: z.string().trim().min(2).max(80),
	city: z.string().trim().min(2).max(80)
});

export const consentsSchema = z.object({
	/** Terms of sale: required to buy. */
	terms: z.literal(true),
	/** Privacy policy acknowledgement: required to buy. */
	privacy: z.literal(true),
	/** Marketing by email: optional, never pre-selected (FR-COM-06). */
	marketingEmail: z.boolean(),
	/**
	 * The buyer declares being 18 or older (S11): never pre-selected; the API requires it
	 * on purchases that give chances and records it only there.
	 */
	adultDeclaration: z.boolean().default(false)
});

export const checkoutRequestSchema = z
	.object({
		lines: z.array(cartLineSchema).min(1).max(20),
		buyer: buyerSchema,
		delivery: z.object({
			method: z.enum(deliveryMethods),
			address: addressSchema.optional()
		}),
		consents: consentsSchema,
		campaignSlug: z.string().max(80).optional(),
		/** The links the buyer came through (odd/tasks/tracking-links.md S3). Malformed attribution is dropped, never a reason to refuse the purchase. */
		attribution: attributionSchema.optional().catch(undefined),
		/** How the buyer reached the payment (odd/tasks/checkout-insights.md S2); dropped when malformed, like the attribution. */
		context: checkoutContextInputSchema.optional().catch(undefined)
	})
	.superRefine((value, ctx) => {
		if (value.delivery.method !== 'shipping') return;
		const { address } = value.delivery;
		if (!address) {
			ctx.addIssue({ code: 'custom', message: 'Shipping requires an address', path: ['delivery', 'address'] });
			return;
		}
		// Shipping goes to the city and province the buyer gave (S7); the web fills them from the buyer.
		if (address.city !== value.buyer.city) ctx.addIssue({ code: 'custom', message: 'Shipping goes to the buyer city', path: ['delivery', 'address', 'city'] });
		if (address.province !== value.buyer.province) {
			ctx.addIssue({ code: 'custom', message: 'Shipping goes to the buyer province', path: ['delivery', 'address', 'province'] });
		}
	});
export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;

/**
 * A direct-link order from /enlaces (odd/tasks/direct-raffle-checkout.md S1, S3): no buyer, cart or
 * price from the client; the product comes from the link page setting. Only the links the buyer
 * came through, dropped when malformed like on the cart's checkout. /sorteo may name the option the
 * buyer picked (odd/tasks/sorteo-route.md S4, S6), only by its id: the API checks, prices and counts it.
 */
export const directOrderRequestSchema = z
	.object({
		attribution: attributionSchema.optional().catch(undefined),
		variantId: z.uuid().optional(),
		// How the buyer reached the payment (odd/tasks/checkout-insights.md S2); a malformed one is dropped.
		context: checkoutContextInputSchema.optional().catch(undefined)
	})
	.default({ attribution: undefined });
export type DirectOrderRequest = z.infer<typeof directOrderRequestSchema>;

/**
 * A buyer identity read from Mercado Pago's payer on a direct-link order (odd/tasks/direct-raffle-checkout.md
 * S5): never typed on a form, so the forms keep `documentTypes`. `normalizeDocument` checks the number.
 */
export const payerIdentitySchema = z.object({
	type: z.enum(payerIdentityTypes),
	number: z.string().trim().min(1).max(20)
});
export type PayerIdentity = z.infer<typeof payerIdentitySchema>;

export const lookupStartSchema = z.object({
	documentType: z.enum(documentTypes),
	documentNumber: z.string().trim().min(5).max(20)
});

export const lookupVerifySchema = z.object({
	challengeId: z.uuid(),
	code: z.string().trim().regex(/^\d{6}$/, 'El código tiene 6 dígitos')
});

export const receiptLookupSchema = z.object({
	reference: z.string().trim().regex(/^[A-Z0-9-]{6,24}$/),
	accessCode: z.string().trim().regex(/^[A-Z0-9]{10}$/)
});

/**
 * The return page tells the API the buyer came back from Mercado Pago (odd/tasks/checkout-insights.md
 * S2), authorised by the receipt like the status check, never by the reference alone.
 */
export const returnRecordSchema = receiptLookupSchema.extend({ status: returnStatusSchema });

/**
 * The checkout email, trimmed and lowercased as orders store it, then checked like the checkout's.
 * The admin's correction of an order's email uses it too (odd/tasks/checkout-two-steps.md S5).
 */
export const orderEmailSchema = z.string().trim().toLowerCase().pipe(buyerSchema.shape.email);

const buyerNamePart = (what: string) =>
	z
		.string(`Ingresá el ${what}`)
		.trim()
		.min(1, `Ingresá el ${what}`)
		.max(80, `El ${what} puede tener hasta 80 caracteres`);

/** The buyer's first and last name set by hand in the order detail (odd/tasks/order-buyer-data.md S3). */
export const buyerNameSchema = z.object({ firstName: buyerNamePart('nombre'), lastName: buyerNamePart('apellido') });

/** Sending a purchase email again, optionally to a corrected email; `requestId` makes a repeated post send once (S5). */
export const orderResendSchema = z.object({
	email: z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), orderEmailSchema.optional()),
	requestId: z.uuid()
});
