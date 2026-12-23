import { and, asc, eq, inArray, schema as s, type Tx } from '@sortea/db';
import { imageMediaRefSchema, resolveTheme, type ThemeTokens } from '@sortea/domain';
import type { TicketBrand, TicketHolding, TicketImage } from './ticket';

/**
 * What one order's ticket is drawn from, read the same way by the worker's purchase email and by the
 * API's return-page download (ADR 0023), so both give the same bytes for the same order.
 */

/** The organization as its site shows it: name, address, theme and published logo. */
export interface TicketSite {
	readonly name: string;
	/** The primary domain over https, or the web's fallback origin for a local one. */
	readonly origin: string;
	readonly tokens: ThemeTokens;
	/** The published brand logo on the organization's own site, in any format; null without one. */
	readonly logoUrl: string | null;
}

/** The organization's name, primary domain, active theme and published logo. */
export async function loadTicketSite(tx: Tx, organizationId: string, webFallbackOrigin: string): Promise<TicketSite> {
	const [org] = await tx.select().from(s.organizations).where(eq(s.organizations.id, organizationId));
	const [domain] = await tx
		.select()
		.from(s.organizationDomains)
		.where(and(eq(s.organizationDomains.organizationId, organizationId), eq(s.organizationDomains.isPrimary, true)));
	const [theme] = await tx
		.select()
		.from(s.organizationThemes)
		.where(and(eq(s.organizationThemes.organizationId, organizationId), eq(s.organizationThemes.isActive, true)));
	const host = domain?.hostname ?? null;
	const local = !host || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost');
	const origin = local ? withHost(webFallbackOrigin, host) : `https://${host}`;
	return { name: org!.name, origin, tokens: resolveTheme(theme?.tokens ?? {}).tokens, logoUrl: await logoUrl(tx, organizationId, origin) };
}

function withHost(fallback: string, host: string | null): string {
	const url = new URL(fallback);
	if (host?.endsWith('.localhost')) url.hostname = host;
	return url.origin;
}

/**
 * Where the published brand logo is served on the organization's own site: an uploaded image of
 * this organization or a path of the site. A logo on another host is never fetched.
 */
async function logoUrl(tx: Tx, organizationId: string, origin: string): Promise<string | null> {
	const [block] = await tx
		.select({ content: s.cmsBlocks.content, publishedAt: s.cmsBlocks.publishedAt })
		.from(s.cmsBlocks)
		.where(and(eq(s.cmsBlocks.organizationId, organizationId), eq(s.cmsBlocks.key, 'brand'), eq(s.cmsBlocks.locale, 'es-AR')));
	const logo = block?.publishedAt ? block.content?.logo : null;
	if (typeof logo !== 'string') return null;
	if (imageMediaRefSchema.safeParse(logo).success) {
		const path = logo.slice('media:'.length);
		return path.startsWith(`${organizationId}/`) ? `${origin}/media/${path}` : null;
	}
	return /^\/(?!\/)[A-Za-z0-9/_.-]{1,200}$/.test(logo) ? `${origin}${logo}` : null;
}

/** The ticket's brand: the theme's default mode, its fonts and radius, the logo `loadImage` gives, and the site's host. */
export async function ticketBrand(site: TicketSite, loadImage: (url: string) => Promise<TicketImage | null>): Promise<TicketBrand> {
	const logo = site.logoUrl ? await loadImage(site.logoUrl) : null;
	const { tokens } = site;
	return {
		name: site.name,
		palette: tokens[tokens.defaultMode],
		fontDisplay: tokens.fontDisplay,
		fontBody: tokens.fontBody,
		radius: tokens.radius,
		logo,
		site: new URL(site.origin).host
	};
}

/** One campaign of an order and its eligible coupons, in ascending order. */
export interface TicketCampaign {
	readonly title: string;
	readonly entryDigits: number;
	readonly drawAt: Date | null;
	readonly timezone: string;
	readonly numbers: number[];
	/**
	 * Every eligible coupon the order's buyer (its contact, one per normalized document) holds in the
	 * campaign from the purchases confirmed up to this one, this one included, and how many purchases
	 * they came in (odd/tasks/raffle-upgrade-2026-12-23.md S3). Later purchases never count, so an older
	 * order's ticket stays the same.
	 */
	readonly held: TicketHolding;
}

/**
 * The campaigns an order has eligible coupons in, one ticket each, in the order the purchase email
 * lists them (the campaign of the lowest coupon first). Empty when the order has none.
 */
export async function orderTicketCampaigns(tx: Tx, orderId: string): Promise<TicketCampaign[]> {
	const entries = await tx
		.select({
			number: s.participationEntries.entryNumber,
			contactId: s.participationEntries.contactId,
			campaignId: s.campaigns.id,
			campaign: s.campaigns.title,
			entryDigits: s.campaigns.entryDigits,
			drawAt: s.campaigns.drawAt,
			timezone: s.campaigns.timezone
		})
		.from(s.participationEntries)
		.innerJoin(s.campaigns, eq(s.campaigns.id, s.participationEntries.campaignId))
		.where(and(eq(s.participationEntries.orderId, orderId), eq(s.participationEntries.status, 'eligible')))
		.orderBy(asc(s.participationEntries.entryNumber));
	const groups = new Map<string, TicketCampaign & { held: { numbers: number[]; orders: number } }>();
	for (const entry of entries) {
		const group = groups.get(entry.campaignId) ?? {
			title: entry.campaign,
			numbers: [],
			entryDigits: entry.entryDigits,
			drawAt: entry.drawAt,
			timezone: entry.timezone,
			held: { numbers: [], orders: 0 }
		};
		group.numbers.push(entry.number);
		groups.set(entry.campaignId, group);
	}
	if (!entries.length) return [];

	// A confirmed purchase gets its coupons after every coupon of the campaign confirmed before it, so the
	// purchases "up to this one" are the ones whose lowest coupon is not above this one's: an order of
	// confirmation with no ties, unlike payment times, and the same however late the ticket is drawn.
	const owned = await tx
		.select({ campaignId: s.participationEntries.campaignId, number: s.participationEntries.entryNumber, orderId: s.participationEntries.orderId })
		.from(s.participationEntries)
		.where(
			and(
				eq(s.participationEntries.contactId, entries[0]!.contactId),
				inArray(s.participationEntries.campaignId, [...groups.keys()]),
				eq(s.participationEntries.status, 'eligible')
			)
		)
		.orderBy(asc(s.participationEntries.entryNumber));
	// Per campaign and order: one order may have coupons in several campaigns.
	const firstCoupon = new Map<string, number>();
	for (const entry of owned) if (!firstCoupon.has(`${entry.campaignId}:${entry.orderId}`)) firstCoupon.set(`${entry.campaignId}:${entry.orderId}`, entry.number);
	const purchases = new Map<string, Set<string>>();
	for (const entry of owned) {
		const group = groups.get(entry.campaignId)!;
		if (firstCoupon.get(`${entry.campaignId}:${entry.orderId}`)! > group.numbers[0]!) continue;
		group.held.numbers.push(entry.number);
		purchases.set(entry.campaignId, (purchases.get(entry.campaignId) ?? new Set()).add(entry.orderId));
	}
	for (const [campaignId, group] of groups) group.held.orders = purchases.get(campaignId)?.size ?? 1;
	return [...groups.values()];
}
