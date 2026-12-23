import type { Component } from 'svelte';
import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import CampaignAdminPage from './+page.svelte';

// odd/tasks/checkout-insights.md S6: "No crees que la conversion deba ser una herramienta independiente con seleccion
// de campania? O asociada a cada campana?". The campaign page links to the platform's conversion page with the
// campaign chosen, only for platform staff (the session says so whatever role they hold in the organization).
vi.mock('#lib/server/admin.js', () => ({ adminApi: vi.fn(), adminLoad: vi.fn() }));

const ORG = '6f1d2c3b-4a5e-4f60-8a71-92b3c4d5e6f7';
const CAMPAIGN = '0b8f6c1e-2d3a-4b5c-9d6e-7f8091a2b3c4';
const campaign = {
	id: CAMPAIGN,
	productIds: [],
	products: [],
	slug: 'moto',
	title: 'Moto',
	subtitle: null,
	summary: 'S',
	status: 'open',
	isDemo: false,
	timezone: 'America/Argentina/Buenos_Aires',
	opensAt: '2026-10-20T00:00:00Z',
	closesAt: '2026-12-26T00:00:00Z',
	drawAt: null,
	streamUrl: null,
	replayUrl: null,
	video: null,
	requiredApprovals: [],
	gate: { allowed: true, missing: [], rejected: [] },
	allowedTransitions: [],
	canClose: false,
	approvals: [],
	rules: [],
	chanceVariants: [],
	prizes: [],
	events: [],
	manifest: null,
	totals: { eligibleEntries: 0, participants: 0 }
};

const page = (session: { role: string; platformAdmin: boolean; permissions: string[] }) =>
	render(CampaignAdminPage as Component, {
		props: {
			data: { campaign, prizeEditor: { prizes: [], editable: false, videoEditable: false, videos: [] }, session: { ...session, organization: { id: ORG, currency: 'ARS' } } },
			form: null
		} as never
	}).body;

const link = /<a[^>]*href="([^"]*)"[^>]*>Ver conversión<\/a>/;

describe('the campaign page’s link to its conversion (S6)', () => {
	it('takes platform staff to the conversion page with the campaign chosen, with or without a role here', () => {
		for (const role of ['platform_superadmin', 'org_owner']) {
			const html = page({ role, platformAdmin: true, permissions: ['campaigns.manage', 'dashboard.view'] });
			expect(link.exec(html)?.[1]).toBe(`/admin/plataforma/${ORG}/conversion?campaign=${CAMPAIGN}`);
		}
	});

	it('is never shown to the organization’s roles, the owner included', () => {
		for (const role of ['org_owner', 'org_admin', 'campaign_operator', 'support_agent']) {
			const html = page({ role, platformAdmin: false, permissions: ['campaigns.manage', 'campaigns.operate', 'dashboard.view'] });
			expect(html).not.toContain('Ver conversión');
			expect(html).not.toContain('/admin/plataforma/');
		}
	});
});
