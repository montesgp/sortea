import type { ConversionReportResponse } from '@sortea/domain';
import { error, redirect } from '@sveltejs/kit';
import { ALL_CAMPAIGNS, conversionHref } from '#lib/conversion.js';
import { adminListLoad } from '#lib/server/admin.js';
import type { PageServerLoad } from './$types';

/**
 * «Conversión» (odd/tasks/checkout-insights.md S3, S6): the organization's report, read by the API for
 * platform staff only, whatever role they also hold in it. «Desde» and «Hasta» are typed as dd/mm/aaaa and
 * forwarded as days, and a range the API refuses comes back as `error`. The address names the campaign
 * (`todas`: every order of the range): without one, the page goes to the campaign the API suggests (the
 * one taking participations, else the latest), so every view has an address that can be shared. With a
 * campaign and no dates the API answers its opening to its closing; without, the last 30 days.
 */
export const load: PageServerLoad = async (event) => {
	const { session } = await event.parent();
	if (!session.platformAdmin) error(403, 'Solo el equipo de plataforma accede a esta sección');
	const id = event.params.id;
	const query = event.url.searchParams;
	const chosen = query.get('campaign')?.trim() ?? '';
	const previous = query.get('previous');
	// The form's own submission: another campaign fills its own dates, so the ones of the campaign shown are dropped.
	if (previous !== null) {
		redirect(303, conversionHref(id, chosen, previous === chosen ? { from: query.get('from')?.trim(), to: query.get('to')?.trim() } : {}));
	}
	const path = `/platform/organizations/${id}/conversion`;
	const report = await adminListLoad<ConversionReportResponse>(event, chosen && chosen !== ALL_CAMPAIGNS ? `${path}?campaignId=${encodeURIComponent(chosen)}` : path, ['from', 'to'], {
		from: 'Desde',
		to: 'Hasta'
	});
	const suggested = report.result?.defaultCampaignId;
	if (!chosen && suggested) redirect(303, conversionHref(id, suggested, report.filters));
	return { organizationId: id, campaign: chosen || ALL_CAMPAIGNS, ...report };
};
