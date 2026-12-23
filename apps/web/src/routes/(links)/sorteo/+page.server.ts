import { raffleCheckoutOf } from '@sortea/domain';
import type { PublicChances } from '#lib/chances.js';
import { campaignShareImage } from '#lib/link-preview.js';
import { api } from '#lib/server/api.js';
import { directRaffleCheckout } from '#lib/server/direct-checkout.js';
import type { DirectOption } from '#lib/direct-options.js';
import type { CampaignDetail, Product } from '#lib/server/types.js';
import type { Actions, PageServerLoad } from './$types';

/**
 * /sorteo (odd/tasks/sorteo-route.md S2, S4): the campaign taking participations, as the shop's chances
 * name it, and, with the direct payment on, the options the API offers to pick the chances from (each
 * one unit of a product, its chances and price decided there). Only reads: opening the page never
 * creates an order (ADR 0027 L4).
 */
export const load: PageServerLoad = async (event) => {
	const origin = event.url.origin;
	const catalog = await api<{ products: Product[]; chances: PublicChances | null }>(event, '/public/products');
	const chances = catalog.ok ? catalog.data.chances : null;
	const detail = chances ? await api<CampaignDetail>(event, `/public/campaigns/${encodeURIComponent(chances.campaign.slug)}`) : null;
	if (!detail?.ok || !detail.data.acceptingParticipations) return { origin, campaign: null, options: [] as DirectOption[], preset: null };

	const { slug, title, summary, closesAt } = detail.data;
	const raffle = raffleCheckoutOf(event.locals.site?.content.links);
	const offered = raffle.mode === 'direct' ? await api<{ options: DirectOption[] }>(event, '/checkout/direct-options') : null;
	return {
		origin,
		campaign: { slug, title, summary, closesAt, shareImage: campaignShareImage(detail.data, origin) },
		options: offered?.ok ? offered.data.options : [],
		// The link page's direct payment product is the option chosen from the start (raffle-upgrade L13).
		preset: raffle.mode === 'direct' ? raffle.variantId : null
	};
};

export const actions: Actions = {
	/** The same action as /enlaces' raffle button (odd/tasks/direct-raffle-checkout.md S1, L4), with the chosen option. */
	sorteo: directRaffleCheckout
};
