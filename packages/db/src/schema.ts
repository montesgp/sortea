import {
	approvalBases,
	approvalKinds,
	awardOrders,
	campaignStatuses,
	checkoutPages,
	deviceTypes,
	discrepancyKinds,
	discrepancySeverities,
	expenseCategories,
	identityTypes,
	inAppApps,
	orderOrigins,
	orderStatuses,
	paymentStatuses,
	prizeMechanisms,
	trackingChannels,
	type AppDrawPick,
	type EntryAllocationRule,
	type OpsEventKind,
	type PrizeGalleryItem,
	type ThemeOverrides,
	type TrackingDestination
} from '@sortea/domain';
import { sql } from 'drizzle-orm';
import {
	bigint,
	boolean,
	check,
	date,
	foreignKey,
	index,
	inet,
	integer,
	jsonb,
	pgSchema,
	primaryKey,
	smallint,
	text,
	timestamp,
	unique,
	uniqueIndex,
	uuid
} from 'drizzle-orm/pg-core';

/**
 * Everything lives in the `app` schema, which Supabase's REST API does not
 * expose. Every business table carries `organization_id`; row level security
 * (see migrations/*_tenant_rls.sql) restricts the `sortea_app` role to the
 * organization set for the current transaction.
 */
export const app = pgSchema('app');

const id = () => uuid('id').primaryKey().defaultRandom();
const organizationId = () =>
	uuid('organization_id')
		.notNull()
		.references(() => organizations.id, { onDelete: 'restrict' });
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const ts = (name: string) => timestamp(name, { withTimezone: true });

export const orgRoles = [
	'org_owner',
	'org_admin',
	'finance_manager',
	'campaign_operator',
	'auditor',
	'support_agent',
	/** Runs the live draw only (odd/tasks/draw-room.md T4): the draw room, the Quiniela, the in-app tiradas, the coupon lookup. */
	'draw_host'
] as const;

export const organizationStatus = app.enum('organization_status', ['active', 'suspended']);
export const orgRole = app.enum('org_role', orgRoles);
export const memberStatus = app.enum('member_status', ['invited', 'active', 'disabled']);
export const integrationProvider = app.enum('integration_provider', ['mercadopago', 'resend']);
export const integrationMode = app.enum('integration_mode', ['sandbox', 'production']);
export const integrationStatus = app.enum('integration_status', ['configured', 'verified', 'error']);
export const campaignStatus = app.enum('campaign_status', campaignStatuses);
export const approvalKind = app.enum('approval_kind', approvalKinds);
export const approvalStatus = app.enum('approval_status', ['pending', 'approved', 'rejected']);
/** ADR 0015: a recorded authority and reference, or the owner's attestation of paper documentation. */
export const approvalBasis = app.enum('approval_basis', approvalBases);
export const ruleVersionStatus = app.enum('rule_version_status', ['draft', 'locked', 'superseded']);
export const mediaKind = app.enum('media_kind', ['image', 'video', 'youtube']);
export const prizeKind = app.enum('prize_kind', ['vehicle', 'cash', 'product', 'digital']);
export const prizeMechanism = app.enum('prize_mechanism', prizeMechanisms);
export const awardOrder = app.enum('award_order', awardOrders);
export const awardRole = app.enum('award_role', ['winner', 'alternate']);
export const awardStatus = app.enum('award_status', ['pending_verification', 'accepted', 'declined', 'substituted', 'void']);
export const fulfillmentStatus = app.enum('fulfillment_status', ['pending', 'scheduled', 'delivered', 'failed']);
export const productKind = app.enum('product_kind', ['digital', 'physical']);
export const productStatus = app.enum('product_status', ['draft', 'active', 'archived']);
export const offerKind = app.enum('offer_kind', ['upsell', 'bundle']);
/** The form types, and CUIL and the Mercado Pago payer id, which only Mercado Pago gives (odd/tasks/direct-raffle-checkout.md S5). */
export const documentType = app.enum('document_type', identityTypes);
/**
 * `winner_publicity`: the buyer agrees to have their name, city and chances published if a coupon of that purchase wins (S5).
 * `adult_declaration`: the buyer declares being 18 or older, required on every purchase that gives chances (S11).
 */
export const consentPurpose = app.enum('consent_purpose', ['terms', 'privacy', 'marketing_email', 'winner_publicity', 'adult_declaration']);
export const orderStatus = app.enum('order_status', orderStatuses);
export const orderOrigin = app.enum('order_origin', orderOrigins);
export const deliveryMethod = app.enum('delivery_method', ['digital', 'pickup', 'shipping']);
export const paymentStatus = app.enum('payment_status', paymentStatuses);
export const entryStatus = app.enum('entry_status', ['eligible', 'void']);
export const ledgerEvent = app.enum('ledger_event', ['allocated', 'voided']);
export const outboxStatus = app.enum('outbox_status', ['pending', 'processing', 'done', 'dead']);
export const notificationStatus = app.enum('notification_status', ['queued', 'sent', 'failed']);
export const reconciliationRunKind = app.enum('reconciliation_run_kind', ['operations', 'settlements']);
export const reconciliationRunTrigger = app.enum('reconciliation_run_trigger', ['scheduled', 'manual', 'upload']);
export const reconciliationRunStatus = app.enum('reconciliation_run_status', ['running', 'completed', 'failed']);
export const discrepancyKind = app.enum('discrepancy_kind', discrepancyKinds);
export const discrepancySeverity = app.enum('discrepancy_severity', discrepancySeverities);
export const reconciliationItemStatus = app.enum('reconciliation_item_status', ['open', 'resolved']);
export const reconciliationResolution = app.enum('reconciliation_resolution', ['provider_state_applied', 'cleared', 'accepted']);
export const trackingChannel = app.enum('tracking_channel', trackingChannels);
export const expenseCategory = app.enum('expense_category', expenseCategories);

// ─── Tenancy and access ────────────────────────────────────────────────────

export interface OrganizationSettings {
	contact: { email?: string; phone?: string; whatsapp?: string; address?: string; city?: string; mapsUrl?: string };
	social: { instagram?: string; youtube?: string; tiktok?: string; facebook?: string };
	delivery: { pickupEnabled: boolean; shippingEnabled: boolean; shippingFeeMinor: number; pickupNote?: string };
	legal: { termsVersion: string; privacyVersion: string; businessName?: string; taxId?: string };
}

export const organizations = app.table('organizations', {
	id: id(),
	slug: text('slug').notNull().unique(),
	name: text('name').notNull(),
	status: organizationStatus('status').notNull().default('active'),
	locale: text('locale').notNull().default('es-AR'),
	timezone: text('timezone').notNull().default('America/Argentina/Buenos_Aires'),
	currency: text('currency').notNull().default('ARS'),
	orderPrefix: text('order_prefix').notNull(),
	modules: text('modules').array().notNull().default(sql`'{cms,commerce,campaigns}'::text[]`),
	settings: jsonb('settings').$type<OrganizationSettings>().notNull(),
	createdAt: createdAt(),
	updatedAt: updatedAt()
});

export const organizationDomains = app.table('organization_domains', {
	id: id(),
	organizationId: organizationId(),
	hostname: text('hostname').notNull().unique(),
	isPrimary: boolean('is_primary').notNull().default(false),
	verifiedAt: ts('verified_at'),
	createdAt: createdAt()
});

export const organizationThemes = app.table(
	'organization_themes',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id'),
		version: integer('version').notNull().default(1),
		tokens: jsonb('tokens').$type<ThemeOverrides>().notNull(),
		isActive: boolean('is_active').notNull().default(true),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('organization_themes_active_uq')
			.on(t.organizationId, sql`coalesce(${t.campaignId}, '00000000-0000-0000-0000-000000000000'::uuid)`)
			.where(sql`${t.isActive}`)
	]
);

export const organizationIntegrations = app.table(
	'organization_integrations',
	{
		id: id(),
		organizationId: organizationId(),
		provider: integrationProvider('provider').notNull(),
		mode: integrationMode('mode').notNull(),
		status: integrationStatus('status').notNull().default('configured'),
		/** Non-secret settings: public key, collector (merchant) id, sender address. */
		publicConfig: jsonb('public_config').$type<Record<string, string>>().notNull().default({}),
		/** AES-GCM sealed JSON of secrets; never leaves the API. */
		sealedSecrets: text('sealed_secrets').notNull(),
		keyVersion: integer('key_version').notNull(),
		secretHint: text('secret_hint').notNull(),
		version: integer('version').notNull().default(1),
		isActive: boolean('is_active').notNull().default(true),
		/**
		 * Set when another account replaced this one. A retired account keeps its sealed
		 * credentials so the payments of its orders can still be verified, until the
		 * organization's accounts are disconnected.
		 */
		retiredAt: ts('retired_at'),
		lastVerifiedAt: ts('last_verified_at'),
		lastError: text('last_error'),
		updatedBy: uuid('updated_by'),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		// Every account the organization used is kept; only one of them is active.
		uniqueIndex('organization_integrations_active_uq').on(t.organizationId, t.provider).where(sql`${t.isActive}`),
		index('organization_integrations_org_idx').on(t.organizationId, t.provider)
	]
);

// ─── Back-office sign-in (ADR 0020) ────────────────────────────────────────

export const adminUserStatus = app.enum('admin_user_status', ['active', 'disabled']);
export const adminAssurance = app.enum('admin_assurance', ['password', 'mfa']);

/**
 * People who sign in to the panel. Platform data, not tenant data: one person
 * may belong to several organizations (`organization_members`) and to the
 * platform staff (`platform_admins`), both keyed by this id, which kept the ids
 * of the former Supabase Auth users. No grant to `sortea_app`: only the API's
 * named sign-in paths and the operator commands read these tables, with the
 * owner connection (migration 0018).
 */
export const adminUsers = app.table(
	'admin_users',
	{
		id: id(),
		email: text('email').notNull(),
		/** Optional display name (≤ 60 characters) shown next to the email in the console; set by platform staff. */
		alias: text('alias'),
		/** `scrypt$N=…,r=…,p=…$<salt>$<key>`: algorithm and parameters travel with the hash. */
		passwordHash: text('password_hash').notNull(),
		status: adminUserStatus('status').notNull().default('active'),
		/** Set for a password someone else chose (a new or reset account): the panel asks for a new one first. */
		mustChangePassword: boolean('must_change_password').notNull().default(false),
		/** The TOTP secret sealed with SECRETS_KEY_RING, bound to the user id. */
		totpSecretSealed: text('totp_secret_sealed'),
		/** Null while an enrolment waits for its first code. */
		totpConfirmedAt: ts('totp_confirmed_at'),
		/** The last 30-second step accepted: a code of that step or an older one is refused. */
		totpLastStep: bigint('totp_last_step', { mode: 'number' }),
		passwordChangedAt: ts('password_changed_at'),
		lastSignInAt: ts('last_sign_in_at'),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('admin_users_email_uq').on(sql`lower(${t.email})`)]
);

/**
 * Opaque sign-in sessions. Only the SHA-256 of the token is stored, so a copy of
 * the table cannot be replayed. The row is the source of truth: revoking it, or
 * disabling its user, ends the session on the next request.
 */
export const adminSessions = app.table(
	'admin_sessions',
	{
		id: id(),
		tokenHash: text('token_hash').notNull(),
		userId: uuid('user_id')
			.notNull()
			.references(() => adminUsers.id, { onDelete: 'cascade' }),
		assurance: adminAssurance('assurance').notNull().default('password'),
		createdAt: createdAt(),
		lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
		expiresAt: ts('expires_at').notNull(),
		idleExpiresAt: ts('idle_expires_at').notNull(),
		revokedAt: ts('revoked_at'),
		/** Where it started, for the person's own review: the client address and a shortened user agent. */
		address: text('address'),
		userAgent: text('user_agent')
	},
	(t) => [uniqueIndex('admin_sessions_token_uq').on(t.tokenHash), index('admin_sessions_user_idx').on(t.userId)]
);

/**
 * Browsers a user chose to remember after a correct TOTP code
 * (odd/tasks/launch-prep-2026-11-10.md, S1): signing in there with the right
 * password gives an `mfa` session without the code. Only the SHA-256 of the
 * token is stored. The expiry is absolute (30 days from creation; using the
 * device does not extend it), and a password change or reset, an MFA reset,
 * disabling the user or "Olvidar los dispositivos recordados" revoke them all.
 */
export const adminTrustedDevices = app.table(
	'admin_trusted_devices',
	{
		id: id(),
		userId: uuid('user_id')
			.notNull()
			.references(() => adminUsers.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull(),
		createdAt: createdAt(),
		expiresAt: ts('expires_at').notNull(),
		lastUsedAt: ts('last_used_at'),
		revokedAt: ts('revoked_at'),
		/** A shortened user agent, for the person's own review. */
		userAgent: text('user_agent')
	},
	(t) => [uniqueIndex('admin_trusted_devices_token_uq').on(t.tokenHash), index('admin_trusted_devices_user_idx').on(t.userId)]
);

/**
 * Failed sign-in counters of the API (SECURITY.md, "Acceso al panel"), behind
 * the web's own throttle. Keys are `account:<sha256 of the email>`,
 * `device:<sha256 of the known-device id>` and `address:<client address>`, so
 * no email is stored and unknown emails are counted like known ones.
 */
export const adminSignInThrottle = app.table('admin_sign_in_throttle', {
	key: text('key').primaryKey(),
	failures: integer('failures').notNull().default(0),
	windowStartedAt: ts('window_started_at').notNull(),
	lockedUntil: ts('locked_until')
});

/** Platform staff (`platform_superadmin`), by `admin_users` id. */
export const platformAdmins = app.table('platform_admins', {
	userId: uuid('user_id').primaryKey(),
	email: text('email').notNull(),
	createdAt: createdAt()
});

export const organizationMembers = app.table(
	'organization_members',
	{
		id: id(),
		organizationId: organizationId(),
		userId: uuid('user_id').notNull(),
		email: text('email').notNull(),
		role: orgRole('role').notNull(),
		status: memberStatus('status').notNull().default('active'),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('organization_members_uq').on(t.organizationId, t.userId), index('organization_members_user_idx').on(t.userId)]
);

// ─── CMS ───────────────────────────────────────────────────────────────────

/**
 * One row per block and locale. `content` is what the public site shows (null
 * until first published); editors work on `draft` and publish it explicitly.
 */
export const cmsBlocks = app.table(
	'cms_blocks',
	{
		id: id(),
		organizationId: organizationId(),
		key: text('key').notNull(),
		locale: text('locale').notNull().default('es-AR'),
		content: jsonb('content').$type<Record<string, unknown>>(),
		version: integer('version').notNull().default(1),
		publishedAt: ts('published_at'),
		publishedBy: uuid('published_by'),
		draft: jsonb('draft').$type<Record<string, unknown>>(),
		draftUpdatedAt: ts('draft_updated_at'),
		updatedBy: uuid('updated_by'),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('cms_blocks_uq').on(t.organizationId, t.key, t.locale)]
);

/** Every published version of a block, append-only. */
export const cmsBlockRevisions = app.table(
	'cms_block_revisions',
	{
		id: id(),
		organizationId: organizationId(),
		blockId: uuid('block_id')
			.notNull()
			.references(() => cmsBlocks.id),
		key: text('key').notNull(),
		locale: text('locale').notNull(),
		version: integer('version').notNull(),
		content: jsonb('content').$type<Record<string, unknown>>().notNull(),
		publishedBy: uuid('published_by'),
		publishedAt: ts('published_at').notNull().defaultNow()
	},
	(t) => [uniqueIndex('cms_block_revisions_uq').on(t.blockId, t.version)]
);

/** Images uploaded to the public media bucket, named by content hash under the organization. */
export const cmsMedia = app.table(
	'cms_media',
	{
		id: id(),
		organizationId: organizationId(),
		storagePath: text('storage_path').notNull().unique(),
		sha256: text('sha256').notNull(),
		contentType: text('content_type').notNull(),
		sizeBytes: integer('size_bytes').notNull(),
		filename: text('filename').notNull(),
		uploadedBy: uuid('uploaded_by'),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('cms_media_sha_uq').on(t.organizationId, t.sha256)]
);

// ─── Campaigns, rules and prizes ──────────────────────────────────────────

export const campaigns = app.table(
	'campaigns',
	{
		id: id(),
		organizationId: organizationId(),
		slug: text('slug').notNull(),
		title: text('title').notNull(),
		subtitle: text('subtitle'),
		summary: text('summary').notNull(),
		status: campaignStatus('status').notNull().default('draft'),
		timezone: text('timezone').notNull(),
		/** Null while a draft waits for its dates; set before it is published (S5, owner feedback 2026-11-10). */
		opensAt: ts('opens_at'),
		closesAt: ts('closes_at'),
		drawAt: ts('draw_at'),
		streamUrl: text('stream_url'),
		replayUrl: text('replay_url'),
		/** Free text describing the authorized modality, filled in from the legal approval. */
		modality: text('modality'),
		authority: text('authority'),
		requiredApprovals: approvalKind('required_approvals').array().notNull().default(sql`'{legal,psp}'`),
		/** Demo campaigns are labelled as such everywhere they are shown. */
		isDemo: boolean('is_demo').notNull().default(false),
		/** Next coupon number, from 0; incremented under a row lock and always below 10^entry_digits (ADR 0014). */
		nextEntryNumber: integer('next_entry_number').notNull().default(0),
		/** Coupon digits: the pool is 0 … 10^entry_digits − 1 (ADR 0014). */
		entryDigits: smallint('entry_digits').notNull().default(4),
		/** The round being played: 1, then one more each time a vacancy reopens the campaign (ADR 0014 §5). */
		currentRound: integer('current_round').notNull().default(1),
		/** Which prize the first Quiniela match goes to: an essential rule, editable while the prizes are (ADR 0014 §4, draw-room T2). */
		awardOrder: awardOrder('award_order').notNull().default('first_to_last'),
		seo: jsonb('seo').$type<{ title?: string; description?: string; image?: string }>().notNull().default({}),
		/** Optional video of what is raffled: `media:<path>` of an uploaded video or a YouTube link (S9). */
		video: text('video'),
		/** Products its page shows, in catalog order; empty shows every active product (2026-10-18b). */
		productIds: uuid('product_ids').array().notNull().default(sql`'{}'::uuid[]`),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('campaigns_slug_uq').on(t.organizationId, t.slug),
		index('campaigns_status_idx').on(t.organizationId, t.status),
		check('campaigns_entry_digits_check', sql`${t.entryDigits} between 1 and 6`),
		check('campaigns_current_round_check', sql`${t.currentRound} >= 1`),
		// Only a campaign nobody sees yet (or an archived one) may lack its opening and closing.
		check('campaigns_schedule_check', sql`${t.status} in ('draft', 'review', 'archived') or (${t.opensAt} is not null and ${t.closesAt} is not null)`)
	]
);

export const campaignApprovals = app.table(
	'campaign_approvals',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		kind: approvalKind('kind').notNull(),
		status: approvalStatus('status').notNull().default('pending'),
		basis: approvalBasis('basis').notNull().default('document'),
		reference: text('reference'),
		authority: text('authority'),
		notes: text('notes'),
		decidedAt: ts('decided_at'),
		decidedBy: uuid('decided_by'),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('campaign_approvals_uq').on(t.campaignId, t.kind),
		// A paper attestation is always an approval someone decided (ADR 0015).
		check('campaign_approvals_paper_check', sql`${t.basis} = 'document' or (${t.status} = 'approved' and ${t.decidedAt} is not null and ${t.decidedBy} is not null)`)
	]
);

export const campaignRuleVersions = app.table(
	'campaign_rule_versions',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		version: integer('version').notNull(),
		status: ruleVersionStatus('status').notNull().default('draft'),
		bodyMarkdown: text('body_markdown').notNull(),
		eligibility: jsonb('eligibility').$type<{ minAge: number; residency: string; excluded: string[] }>().notNull(),
		entryRule: jsonb('entry_rule').$type<EntryAllocationRule>().notNull(),
		contentHash: text('content_hash'),
		lockedAt: ts('locked_at'),
		approvedBy: uuid('approved_by'),
		announcement: text('announcement'),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('campaign_rule_versions_uq').on(t.campaignId, t.version)]
);

export const campaignMedia = app.table('campaign_media', {
	id: id(),
	organizationId: organizationId(),
	campaignId: uuid('campaign_id')
		.notNull()
		.references(() => campaigns.id),
	kind: mediaKind('kind').notNull(),
	role: text('role').notNull().default('gallery'),
	url: text('url').notNull(),
	alt: text('alt').notNull(),
	position: integer('position').notNull().default(0),
	createdAt: createdAt()
});

export const campaignFaqs = app.table('campaign_faqs', {
	id: id(),
	organizationId: organizationId(),
	campaignId: uuid('campaign_id').references(() => campaigns.id),
	question: text('question').notNull(),
	answer: text('answer').notNull(),
	position: integer('position').notNull().default(0)
});

export const prizes = app.table(
	'prizes',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		position: integer('position').notNull(),
		kind: prizeKind('kind').notNull(),
		title: text('title').notNull(),
		description: text('description'),
		declaredValueMinor: bigint('declared_value_minor', { mode: 'number' }).notNull(),
		currency: text('currency').notNull().default('ARS'),
		quantity: integer('quantity').notNull().default(1),
		alternatesCount: integer('alternates_count').notNull().default(1),
		/** Decided by the Quiniela extracts or recorded by hand (ADR 0014 §2). */
		mechanism: prizeMechanism('mechanism').notNull().default('manual'),
		conditions: text('conditions'),
		imageUrl: text('image_url'),
		/** Optional video of the prize, like the campaign's; editable after the campaign opens (presentation only). */
		video: text('video'),
		/** Photos and videos of the prize in order, shown like a product page (owner-feedback-2026-11-14 S7); presentation only, like the image and the video. */
		gallery: jsonb('gallery').$type<PrizeGalleryItem[]>().notNull().default([]),
		createdAt: createdAt()
	},
	(t) => [index('prizes_campaign_idx').on(t.campaignId, t.position)]
);

export const prizeAwards = app.table(
	'prize_awards',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		prizeId: uuid('prize_id')
			.notNull()
			.references(() => prizes.id),
		/** Which unit of the prize (1..quantity). */
		slot: integer('slot').notNull(),
		role: awardRole('role').notNull(),
		rank: integer('rank').notNull(),
		entryId: uuid('entry_id').references(() => participationEntries.id),
		status: awardStatus('status').notNull().default('pending_verification'),
		decidedAt: ts('decided_at'),
		decidedBy: uuid('decided_by'),
		/** Who entered the result of the authorized mechanism. */
		recordedBy: uuid('recorded_by'),
		notes: text('notes'),
		/** The campaign round it was recorded in; its result is public once that round's results are (ADR 0014 §5). */
		round: integer('round').notNull().default(1),
		/** The in-app draw that picked it (ADR 0024); null for a Quiniela match or a result typed in by hand. */
		appDrawId: uuid('app_draw_id').references(() => appDraws.id),
		/** The in-app tirada of one unit that picked it (draw-room T3); null otherwise. */
		appUnitDrawId: uuid('app_unit_draw_id').references(() => appUnitDraws.id),
		/** The drand-backed tirada of an `app` prize that picked it (draw-room T8, ADR 0026); null otherwise. */
		appPrizeDrawId: uuid('app_prize_draw_id').references(() => appPrizeDraws.id),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('prize_awards_uq').on(t.prizeId, t.slot, t.role, t.rank), uniqueIndex('prize_awards_entry_uq').on(t.campaignId, t.entryId)]
);

/** One delivery per accepted award; its history lives in the audit log. */
export const prizeFulfillments = app.table(
	'prize_fulfillments',
	{
		id: id(),
		organizationId: organizationId(),
		awardId: uuid('award_id')
			.notNull()
			.references(() => prizeAwards.id),
		status: fulfillmentStatus('status').notNull().default('pending'),
		scheduledFor: ts('scheduled_for'),
		deliveredAt: ts('delivered_at'),
		evidenceUrl: text('evidence_url'),
		notes: text('notes'),
		updatedBy: uuid('updated_by'),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('prize_fulfillments_award_uq').on(t.awardId)]
);

// ─── Catalog ───────────────────────────────────────────────────────────────

export const products = app.table(
	'products',
	{
		id: id(),
		organizationId: organizationId(),
		slug: text('slug').notNull(),
		name: text('name').notNull(),
		description: text('description').notNull(),
		kind: productKind('kind').notNull(),
		status: productStatus('status').notNull().default('draft'),
		imageUrl: text('image_url'),
		position: integer('position').notNull().default(0),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [uniqueIndex('products_slug_uq').on(t.organizationId, t.slug)]
);

export const productVariants = app.table('product_variants', {
	id: id(),
	organizationId: organizationId(),
	productId: uuid('product_id')
		.notNull()
		.references(() => products.id),
	sku: text('sku').notNull(),
	name: text('name').notNull(),
	priceMinor: bigint('price_minor', { mode: 'number' }).notNull(),
	currency: text('currency').notNull().default('ARS'),
	stock: integer('stock'),
	maxPerOrder: integer('max_per_order').notNull().default(5),
	availableFrom: ts('available_from'),
	availableUntil: ts('available_until'),
	active: boolean('active').notNull().default(true),
	createdAt: createdAt()
});

/**
 * Private files (e.g. the PDF manual) served only through signed, expiring grants. A digital
 * product may hold several, each with its own download link, listed by `position`
 * (owner-feedback-2026-11-11b, S2).
 */
export const productAssets = app.table('product_assets', {
	id: id(),
	organizationId: organizationId(),
	productId: uuid('product_id')
		.notNull()
		.references(() => products.id),
	storagePath: text('storage_path').notNull(),
	filename: text('filename').notNull(),
	contentType: text('content_type').notNull(),
	sizeBytes: integer('size_bytes').notNull(),
	position: integer('position').notNull().default(0),
	createdAt: createdAt()
});

export const offers = app.table('offers', {
	id: id(),
	organizationId: organizationId(),
	kind: offerKind('kind').notNull(),
	anchorProductId: uuid('anchor_product_id').references(() => products.id),
	title: text('title').notNull(),
	description: text('description'),
	active: boolean('active').notNull().default(true),
	createdAt: createdAt()
});

export const offerItems = app.table(
	'offer_items',
	{
		organizationId: organizationId(),
		offerId: uuid('offer_id')
			.notNull()
			.references(() => offers.id),
		variantId: uuid('variant_id')
			.notNull()
			.references(() => productVariants.id),
		position: integer('position').notNull().default(0),
		pitch: text('pitch')
	},
	(t) => [primaryKey({ columns: [t.offerId, t.variantId] })]
);

// ─── Contacts and consent ─────────────────────────────────────────────────

export const contacts = app.table('contacts', {
	id: id(),
	organizationId: organizationId(),
	firstName: text('first_name').notNull(),
	lastName: text('last_name').notNull(),
	/** Null for a direct-link payer Mercado Pago gave no email for (odd/tasks/direct-raffle-checkout.md S6); never a placeholder. */
	email: text('email'),
	emailVerifiedAt: ts('email_verified_at'),
	phone: text('phone'),
	createdAt: createdAt(),
	updatedAt: updatedAt()
});

export const contactIdentifiers = app.table(
	'contact_identifiers',
	{
		id: id(),
		organizationId: organizationId(),
		contactId: uuid('contact_id')
			.notNull()
			.references(() => contacts.id),
		documentType: documentType('document_type').notNull(),
		documentNumber: text('document_number').notNull(),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('contact_identifiers_uq').on(t.organizationId, t.documentType, t.documentNumber)]
);

export const contactConsents = app.table('contact_consents', {
	id: id(),
	organizationId: organizationId(),
	contactId: uuid('contact_id')
		.notNull()
		.references(() => contacts.id),
	purpose: consentPurpose('purpose').notNull(),
	granted: boolean('granted').notNull(),
	policyVersion: text('policy_version').notNull(),
	source: text('source').notNull(),
	orderId: uuid('order_id'),
	recordedAt: createdAt()
});

// ─── Orders and payments ──────────────────────────────────────────────────

/**
 * Buyer data as entered on this order. The contact's email is never overwritten
 * by a later checkout: the code that opens every purchase goes to the first (or verified)
 * address, so typing someone else's DNI cannot redirect it. Another email used here gets a
 * code that opens only the orders made with it (owner feedback 2026-11-15b S4).
 */
export interface BuyerSnapshot {
	firstName: string;
	lastName: string;
	/**
	 * Always set on a cart order. Null on a direct-link order whose Mercado Pago payer gave no
	 * email; `orders.buyer_email_missing` records it (odd/tasks/direct-raffle-checkout.md S6).
	 */
	email: string | null;
	phone: string | null;
	/**
	 * Where the buyer lives (S7). Orders placed before it was asked have neither.
	 * `country` (ISO alpha-2, S6) is absent on orders placed before it was asked: read it
	 * with `buyerCountry`, which answers the organization's country.
	 */
	country?: string;
	province?: string;
	city?: string;
	/**
	 * Where the name of a direct-link buyer came from (odd/tasks/order-buyer-data.md S1, S3): the Mercado Pago
	 * payer, the card holder (`card`, the whole name in `firstName`), or set by hand in the back office
	 * (`manual`), which nothing read from Mercado Pago replaces. Absent on cart orders, typed by the buyer,
	 * and when Mercado Pago gave no name.
	 */
	nameSource?: 'payer' | 'card' | 'manual';
}

export interface PricingSnapshot {
	lines: { variantId: string; name: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number }[];
	subtotalMinor: number;
	deliveryFeeMinor: number;
	totalMinor: number;
	currency: string;
	pricedAt: string;
}

export const orders = app.table(
	'orders',
	{
		id: id(),
		organizationId: organizationId(),
		reference: text('reference').notNull(),
		accessCodeHash: text('access_code_hash').notNull(),
		/**
		 * The buyer's contact and snapshot. A cart order has both from its creation; a direct-link
		 * order is created before the payment with neither and gets them from Mercado Pago's payer
		 * when it is paid (`orders_buyer_check`, odd/tasks/direct-raffle-checkout.md S1, S5).
		 */
		contactId: uuid('contact_id').references(() => contacts.id),
		buyer: jsonb('buyer').$type<BuyerSnapshot>(),
		/** Where the order came from (S7); orders placed before it was recorded are cart orders. */
		origin: orderOrigin('origin').notNull().default('cart'),
		/**
		 * Set when a paid direct-link order had no buyer email to send the purchase to, so nothing
		 * was sent (S6). A cart order always has one.
		 */
		buyerEmailMissing: boolean('buyer_email_missing').notNull().default(false),
		campaignId: uuid('campaign_id').references(() => campaigns.id),
		ruleVersionId: uuid('rule_version_id').references(() => campaignRuleVersions.id),
		status: orderStatus('status').notNull().default('pending_payment'),
		currency: text('currency').notNull(),
		subtotalMinor: bigint('subtotal_minor', { mode: 'number' }).notNull(),
		deliveryFeeMinor: bigint('delivery_fee_minor', { mode: 'number' }).notNull(),
		totalMinor: bigint('total_minor', { mode: 'number' }).notNull(),
		deliveryMethod: deliveryMethod('delivery_method').notNull(),
		deliveryAddress: jsonb('delivery_address').$type<Record<string, string>>(),
		pricingSnapshot: jsonb('pricing_snapshot').$type<PricingSnapshot>().notNull(),
		paymentProvider: text('payment_provider').notNull(),
		/**
		 * The payment account active when the order was created: it is charged, confirmed and
		 * reconciled with it. Null for orders created before accounts were recorded, and after
		 * the accounts are disconnected.
		 */
		paymentIntegrationId: uuid('payment_integration_id').references(() => organizationIntegrations.id, { onDelete: 'set null' }),
		/**
		 * The Mercado Pago order (Orders API, `ORD...`) created for this checkout (ADR 0018). Orders
		 * placed before hold the id of their Preferences API preference; the column keeps its name.
		 */
		providerCheckoutId: text('provider_preference_id'),
		/** Chances the cart quoted when the order was created; they hold coupons while it is payable (ADR 0014). */
		reservedEntries: integer('reserved_entries').notNull().default(0),
		/**
		 * The network guessed from the referrer for a purchase without a valid tracking link
		 * (one of `trackingChannels`); null when there was a link or no guess (odd/tasks/tracking-links.md S4).
		 */
		sourceChannel: text('source_channel'),
		paidAt: ts('paid_at'),
		expiresAt: ts('expires_at').notNull(),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('orders_reference_uq').on(t.organizationId, t.reference),
		index('orders_status_idx').on(t.organizationId, t.status, t.createdAt),
		index('orders_contact_idx').on(t.organizationId, t.contactId),
		index('orders_campaign_status_idx').on(t.campaignId, t.status, t.expiresAt),
		index('orders_payment_integration_idx').on(t.paymentIntegrationId, t.updatedAt),
		// Every origin but the cart pays without the buyer form (isDirectOrigin); written without naming them, as
		// a new enum value cannot be used in the migration that adds it (odd/tasks/checkout-insights.md S1).
		check('orders_buyer_check', sql`${t.origin} <> 'cart' or (${t.buyer} is not null and ${t.contactId} is not null)`)
	]
);

export const orderItems = app.table('order_items', {
	id: id(),
	organizationId: organizationId(),
	orderId: uuid('order_id')
		.notNull()
		.references(() => orders.id),
	productId: uuid('product_id')
		.notNull()
		.references(() => products.id),
	variantId: uuid('variant_id')
		.notNull()
		.references(() => productVariants.id),
	name: text('name').notNull(),
	kind: productKind('kind').notNull(),
	quantity: integer('quantity').notNull(),
	unitPriceMinor: bigint('unit_price_minor', { mode: 'number' }).notNull(),
	lineTotalMinor: bigint('line_total_minor', { mode: 'number' }).notNull()
});

export const payments = app.table(
	'payments',
	{
		id: id(),
		organizationId: organizationId(),
		orderId: uuid('order_id')
			.notNull()
			.references(() => orders.id),
		provider: text('provider').notNull(),
		providerPaymentId: text('provider_payment_id').notNull(),
		status: paymentStatus('status').notNull(),
		statusDetail: text('status_detail'),
		amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
		currency: text('currency').notNull(),
		collectorId: text('collector_id'),
		approvedAt: ts('approved_at'),
		/** Provider-reported financial facts (FR-PAY-06). Null until the provider reports them. */
		feeMinor: bigint('fee_minor', { mode: 'number' }),
		netMinor: bigint('net_minor', { mode: 'number' }),
		refundedMinor: bigint('refunded_minor', { mode: 'number' }).notNull().default(0),
		releaseDate: ts('release_date'),
		releaseStatus: text('release_status'),
		providerUpdatedAt: ts('provider_updated_at'),
		/**
		 * The Mercado Pago operation number: the numeric payment id the account's activity shows
		 * (odd/tasks/order-buyer-data.md S2). Null until a read reports it; never replaced by null.
		 */
		providerOperationId: text('provider_operation_id'),
		createdAt: createdAt(),
		updatedAt: updatedAt()
	},
	(t) => [
		uniqueIndex('payments_provider_uq').on(t.organizationId, t.provider, t.providerPaymentId),
		index('payments_operation_idx').on(t.organizationId, t.providerOperationId),
		index('payments_order_idx').on(t.orderId),
		index('payments_updated_idx').on(t.organizationId, t.updatedAt)
	]
);

/** Every webhook received, valid or not, for audit and replay analysis. */
export const paymentEvents = app.table(
	'payment_events',
	{
		id: id(),
		organizationId: organizationId(),
		provider: text('provider').notNull(),
		requestId: text('request_id'),
		topic: text('topic').notNull(),
		providerPaymentId: text('provider_payment_id'),
		signatureValid: boolean('signature_valid').notNull(),
		/**
		 * The account whose webhook secret validated the signature (the principal first when
		 * several share it), or the account that had the payment. Null for a rejected signature,
		 * and for notifications recorded before migration 0022. No foreign key: the table is
		 * append-only, so the id outlives a disconnected account, like an audit target.
		 */
		integrationId: uuid('integration_id'),
		outcome: text('outcome').notNull(),
		detail: text('detail'),
		receivedAt: createdAt()
	},
	(t) => [
		index('payment_events_payment_idx').on(t.organizationId, t.providerPaymentId),
		index('payment_events_integration_idx').on(t.integrationId, t.receivedAt)
	]
);

// ─── Tracking links ───────────────────────────────────────────────────────

/**
 * A link per video shared on social networks (odd/tasks/tracking-links.md S1). Links are
 * archived, never deleted, so a code is never reused inside its organization.
 */
export const trackingLinks = app.table(
	'tracking_links',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		name: text('name').notNull(),
		channel: trackingChannel('channel').notNull(),
		note: text('note'),
		code: text('code').notNull(),
		/** Where the link lands (odd/tasks/sorteo-route.md S3); links saved before land on the home page. */
		destination: text('destination').$type<TrackingDestination>().notNull().default('home'),
		createdBy: uuid('created_by'),
		createdAt: createdAt(),
		archivedAt: ts('archived_at')
	},
	(t) => [
		uniqueIndex('tracking_links_code_uq').on(t.organizationId, t.code),
		index('tracking_links_campaign_idx').on(t.campaignId, t.createdAt),
		check('tracking_links_destination_check', sql`${t.destination} in ('home', 'links', 'raffle')`)
	]
);

/** Every valid link the buyer of an order came through, with the most recent marked as the last (S3). */
export const orderAttributions = app.table(
	'order_attributions',
	{
		id: id(),
		organizationId: organizationId(),
		orderId: uuid('order_id')
			.notNull()
			.references(() => orders.id),
		trackingLinkId: uuid('tracking_link_id')
			.notNull()
			.references(() => trackingLinks.id),
		touchedAt: ts('touched_at').notNull(),
		isLast: boolean('is_last').notNull().default(false)
	},
	(t) => [
		uniqueIndex('order_attributions_uq').on(t.orderId, t.trackingLinkId),
		uniqueIndex('order_attributions_last_uq').on(t.orderId).where(sql`${t.isLast}`),
		index('order_attributions_link_idx').on(t.trackingLinkId)
	]
);

/**
 * How the buyer of an order reached the payment (odd/tasks/checkout-insights.md S2, ADR 0028): one row
 * per order created since it was recorded, shown only to platform admins. The address and the city are
 * personal data the worker erases after 90 days (S4); the rest stays with the order and goes with it.
 */
export const orderCheckoutContexts = app.table(
	'order_checkout_contexts',
	{
		orderId: uuid('order_id')
			.primaryKey()
			.references(() => orders.id, { onDelete: 'cascade' }),
		organizationId: organizationId(),
		/** The page the purchase started on (`checkoutPages`). */
		page: text('page').notNull(),
		/** The host of the page's `document.referrer`; null without JavaScript or without a referrer. */
		referrerHost: text('referrer_host'),
		/** Truncated to 512 characters. */
		userAgent: text('user_agent'),
		/** Parsed from the user agent: the app of an in-app browser (`inAppApps`), null for a plain browser. */
		inApp: text('in_app'),
		browser: text('browser'),
		device: text('device'),
		os: text('os'),
		/** The client address the web relayed (`x-client-ip`); erased after 90 days. */
		ipAddress: inet('ip_address'),
		/** Approximate location of the address, read offline (DB-IP Lite); the city is erased with the address. */
		country: text('country'),
		region: text('region'),
		city: text('city'),
		/** From the page load to the submit, measured in the browser; null without JavaScript. */
		secondsOnPage: integer('seconds_on_page'),
		/** The first return from Mercado Pago to the result page, the last status it reported and how many returns. */
		returnedAt: ts('returned_at'),
		returnStatus: text('return_status'),
		returnCount: integer('return_count').notNull().default(0),
		/** Returns to /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md S2), counted while the order is not paid. */
		pickerReturns: integer('picker_returns').notNull().default(0),
		createdAt: createdAt()
	},
	(t) => [
		index('order_checkout_contexts_org_idx').on(t.organizationId, t.createdAt),
		check('order_checkout_contexts_page_check', sql.raw(`page in (${checkoutPages.map((page) => `'${page}'`).join(', ')})`)),
		check('order_checkout_contexts_in_app_check', sql.raw(`in_app in (${inAppApps.map((value) => `'${value}'`).join(', ')})`)),
		check('order_checkout_contexts_device_check', sql.raw(`device in (${deviceTypes.map((value) => `'${value}'`).join(', ')})`)),
		check('order_checkout_contexts_seconds_check', sql`${t.secondsOnPage} between 0 and 86400`),
		check('order_checkout_contexts_return_count_check', sql`${t.returnCount} >= 0`),
		check('order_checkout_contexts_picker_returns_check', sql`${t.pickerReturns} >= 0`)
	]
);

// ─── Campaign finance ─────────────────────────────────────────────────────

/**
 * Money spent for a campaign (odd/tasks/campaign-finance.md S2, S4; ADR 0025): hosting, parts,
 * labour, fuel… Each one belongs to one campaign and lowers its result. Loaded and edited by the
 * owner and the finance manager; every change is audited.
 */
export const campaignExpenses = app.table(
	'campaign_expenses',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		category: expenseCategory('category').notNull(),
		detail: text('detail').notNull(),
		amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
		currency: text('currency').notNull(),
		/** The calendar day the money was spent. */
		spentOn: date('spent_on', { mode: 'string' }).notNull(),
		createdBy: uuid('created_by'),
		createdAt: createdAt(),
		updatedBy: uuid('updated_by'),
		updatedAt: updatedAt()
	},
	(t) => [
		index('campaign_expenses_campaign_idx').on(t.organizationId, t.campaignId),
		check('campaign_expenses_amount_check', sql`${t.amountMinor} > 0`),
		check('campaign_expenses_detail_check', sql`length(${t.detail}) between 1 and 200`)
	]
);

// ─── Reconciliation ───────────────────────────────────────────────────────

export interface ReconciliationSummary {
	/** Provider payments examined, and how many matched the platform exactly. */
	examined?: number;
	matched?: number;
	/** Provider payments that are not this platform's sales. */
	ignored?: number;
	discrepancies?: number;
	/** Open items that a fresh provider read showed were already settled. */
	cleared?: number;
	/** Settlement uploads: the file as received. */
	file?: { name: string; sha256: string; rows: number; skipped: number; inserted: number };
}

/** One execution: scheduled or manual operations check, or a settlement report upload. */
export const reconciliationRuns = app.table(
	'reconciliation_runs',
	{
		id: id(),
		organizationId: organizationId(),
		kind: reconciliationRunKind('kind').notNull(),
		trigger: reconciliationRunTrigger('trigger').notNull(),
		status: reconciliationRunStatus('status').notNull().default('running'),
		windowFrom: ts('window_from').notNull(),
		windowTo: ts('window_to').notNull(),
		startedBy: uuid('started_by'),
		startedAt: ts('started_at').notNull().defaultNow(),
		finishedAt: ts('finished_at'),
		summary: jsonb('summary').$type<ReconciliationSummary>().notNull().default({}),
		error: text('error')
	},
	(t) => [
		index('reconciliation_runs_org_idx').on(t.organizationId, t.kind, t.startedAt),
		// One run of each kind at a time per organization, across API instances.
		uniqueIndex('reconciliation_runs_running_uq').on(t.organizationId, t.kind).where(sql`${t.status} = 'running'`)
	]
);

/** A difference between the platform and the provider, kept open until a person resolves it. */
export const reconciliationItems = app.table(
	'reconciliation_items',
	{
		id: id(),
		organizationId: organizationId(),
		/** Null for items raised by the platform itself, such as a paid order left without coupons (ADR 0014). */
		firstRunId: uuid('first_run_id').references(() => reconciliationRuns.id),
		lastRunId: uuid('last_run_id').references(() => reconciliationRuns.id),
		kind: discrepancyKind('kind').notNull(),
		severity: discrepancySeverity('severity').notNull(),
		fingerprint: text('fingerprint').notNull(),
		providerPaymentId: text('provider_payment_id'),
		orderReference: text('order_reference'),
		orderId: uuid('order_id').references(() => orders.id),
		expected: jsonb('expected').$type<Record<string, string | number | null>>().notNull(),
		observed: jsonb('observed').$type<Record<string, string | number | null>>().notNull(),
		status: reconciliationItemStatus('status').notNull().default('open'),
		resolution: reconciliationResolution('resolution'),
		resolutionNote: text('resolution_note'),
		resolvedBy: uuid('resolved_by'),
		resolvedAt: ts('resolved_at'),
		firstSeenAt: ts('first_seen_at').notNull().defaultNow(),
		lastSeenAt: ts('last_seen_at').notNull().defaultNow()
	},
	(t) => [
		uniqueIndex('reconciliation_items_open_uq').on(t.organizationId, t.fingerprint).where(sql`${t.status} = 'open'`),
		index('reconciliation_items_status_idx').on(t.organizationId, t.status, t.lastSeenAt)
	]
);

/** Movements from the provider's settlement report. Append-only: a report is evidence. */
export const paymentSettlements = app.table(
	'payment_settlements',
	{
		id: id(),
		organizationId: organizationId(),
		provider: text('provider').notNull(),
		runId: uuid('run_id')
			.notNull()
			.references(() => reconciliationRuns.id),
		rowKey: text('row_key').notNull(),
		providerPaymentId: text('provider_payment_id').notNull(),
		externalReference: text('external_reference'),
		transactionType: text('transaction_type').notNull(),
		grossMinor: bigint('gross_minor', { mode: 'number' }).notNull(),
		feeMinor: bigint('fee_minor', { mode: 'number' }).notNull(),
		netMinor: bigint('net_minor', { mode: 'number' }).notNull(),
		currency: text('currency').notNull(),
		transactionAt: ts('transaction_at'),
		settledAt: ts('settled_at'),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('payment_settlements_row_uq').on(t.organizationId, t.provider, t.rowKey),
		index('payment_settlements_payment_idx').on(t.organizationId, t.providerPaymentId)
	]
);

// ─── Participations ────────────────────────────────────────────────────────

/** One row per order that produced entries: the second idempotency guard (AC-01). */
export const entryAllocations = app.table(
	'entry_allocations',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		orderId: uuid('order_id')
			.notNull()
			.references(() => orders.id),
		ruleVersionId: uuid('rule_version_id')
			.notNull()
			.references(() => campaignRuleVersions.id),
		entryCount: integer('entry_count').notNull(),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('entry_allocations_order_uq').on(t.orderId)]
);

export const participationEntries = app.table(
	'participation_entries',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		entryNumber: integer('entry_number').notNull(),
		contactId: uuid('contact_id')
			.notNull()
			.references(() => contacts.id),
		orderId: uuid('order_id')
			.notNull()
			.references(() => orders.id),
		holderPseudonym: text('holder_pseudonym').notNull(),
		status: entryStatus('status').notNull().default('eligible'),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('participation_entries_number_uq').on(t.campaignId, t.entryNumber),
		index('participation_entries_contact_idx').on(t.organizationId, t.contactId)
	]
);

/** Append-only history; updates and deletes are blocked by a trigger. */
export const entryLedgerEvents = app.table('entry_ledger_events', {
	id: id(),
	organizationId: organizationId(),
	campaignId: uuid('campaign_id')
		.notNull()
		.references(() => campaigns.id),
	entryId: uuid('entry_id')
		.notNull()
		.references(() => participationEntries.id),
	event: ledgerEvent('event').notNull(),
	reason: text('reason').notNull(),
	orderId: uuid('order_id').references(() => orders.id),
	createdAt: createdAt()
});

export const drawManifests = app.table(
	'draw_manifests',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		/** One manifest per campaign round (ADR 0014 §5). */
		round: integer('round').notNull().default(1),
		ruleVersion: integer('rule_version').notNull(),
		sha256: text('sha256').notNull(),
		content: text('content').notNull(),
		eligibleCount: integer('eligible_count').notNull(),
		voidCount: integer('void_count').notNull(),
		closedAt: ts('closed_at').notNull(),
		publishedAt: ts('published_at'),
		createdAt: createdAt()
	},
	(t) => [uniqueIndex('draw_manifests_round_uq').on(t.campaignId, t.round), check('draw_manifests_round_check', sql`${t.round} >= 1`)]
);

/** Append-only public timeline of the draw: commitment, mechanism, act, results. */
export const drawEvents = app.table('draw_events', {
	id: id(),
	organizationId: organizationId(),
	campaignId: uuid('campaign_id')
		.notNull()
		.references(() => campaigns.id),
	kind: text('kind').notNull(),
	/** The campaign round it belongs to; `result_published` publishes that round's results (ADR 0014 §5). */
	round: integer('round').notNull().default(1),
	title: text('title').notNull(),
	detail: text('detail'),
	evidenceUrl: text('evidence_url'),
	recordedBy: uuid('recorded_by'),
	occurredAt: ts('occurred_at').notNull(),
	createdAt: createdAt()
});

/**
 * The official Quiniela draw that decides the `quiniela` prizes of a campaign
 * round (ADR 0014 §3). Append-only: the extracts, as published, in order.
 */
export const quinielaDraws = app.table(
	'quiniela_draws',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		round: integer('round').notNull().default(1),
		/** Which draw, for example "Quiniela de la Ciudad, Nocturna". */
		source: text('source').notNull(),
		/** The official time of the draw, stored UTC; later than the manifest publication (ADR 0014 §3). */
		drawnAt: ts('drawn_at').notNull(),
		/** The 20 extracts, 1st to 20th, each 0000–9999. */
		extracts: integer('extracts').array().notNull(),
		evidenceUrl: text('evidence_url').notNull(),
		/** SHA-256 of the published manifest the extracts were matched against. */
		manifestSha256: text('manifest_sha256').notNull(),
		recordedBy: uuid('recorded_by'),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('quiniela_draws_round_uq').on(t.campaignId, t.round),
		check('quiniela_draws_round_check', sql`${t.round} >= 1`),
		check('quiniela_draws_extracts_check', sql`cardinality(${t.extracts}) = 20 and 0 <= all(${t.extracts}) and 9999 >= all(${t.extracts})`)
	]
);

/**
 * The in-app draw of the units a round's Quiniela draw left vacant (ADR 0024):
 * one per campaign round, stored before any screen shows it. Append-only: the
 * candidate coupons, the SHA-256 of their canonical text and the picks.
 */
export const appDraws = app.table(
	'app_draws',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		round: integer('round').notNull().default(1),
		/** SHA-256 of `appDrawCandidateText(candidates, entryDigits)`. */
		candidateSha256: text('candidate_sha256').notNull(),
		candidateCount: integer('candidate_count').notNull(),
		/** The eligible coupons with no award at the time of the draw, ascending. */
		candidates: integer('candidates').array().notNull(),
		/** Winners in prize order, then alternates, as drawn. */
		picks: jsonb('picks').$type<AppDrawPick[]>().notNull(),
		drawnAt: ts('drawn_at').notNull(),
		recordedBy: uuid('recorded_by'),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('app_draws_round_uq').on(t.campaignId, t.round),
		check('app_draws_round_check', sql`${t.round} >= 1`),
		check('app_draws_candidates_check', sql`${t.candidateCount} >= 1 and ${t.candidateCount} = cardinality(${t.candidates})`)
	]
);

/**
 * One in-app tirada: one winner drawn for one prize unit (ADR 0024 as amended
 * by odd/tasks/draw-room.md T3; S4, S5). The operator picks a drawable unit
 * (vacant after the round's Quiniela, or every recorded person passed over),
 * and the API stores the candidates, their SHA-256 and the pick before any
 * screen shows it. Append-only; a unit may have several tiradas over time, one
 * per `attempt`, never two at once (the campaign row lock and its winner).
 */
export const appUnitDraws = app.table(
	'app_unit_draws',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		round: integer('round').notNull(),
		/** Its place among the campaign round's tiradas, from 1: the public file is named by it. */
		sequence: integer('sequence').notNull(),
		prizeId: uuid('prize_id')
			.notNull()
			.references(() => prizes.id),
		slot: integer('slot').notNull(),
		/** The unit's tirada number, from 1: a unit whose winner was passed over is drawn again. */
		attempt: integer('attempt').notNull(),
		/** SHA-256 of `appDrawCandidateText(candidates, entryDigits)`. */
		candidateSha256: text('candidate_sha256').notNull(),
		candidateCount: integer('candidate_count').notNull(),
		/** The eligible coupons with no award at the time of the tirada, ascending. */
		candidates: integer('candidates').array().notNull(),
		/** The coupon drawn. */
		entryNumber: integer('entry_number').notNull(),
		drawnAt: ts('drawn_at').notNull(),
		recordedBy: uuid('recorded_by'),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('app_unit_draws_sequence_uq').on(t.campaignId, t.round, t.sequence),
		uniqueIndex('app_unit_draws_attempt_uq').on(t.prizeId, t.slot, t.attempt),
		check('app_unit_draws_numbers_check', sql`${t.round} >= 1 and ${t.sequence} >= 1 and ${t.slot} >= 1 and ${t.attempt} >= 1`),
		check('app_unit_draws_candidates_check', sql`${t.candidateCount} >= 1 and ${t.candidateCount} = cardinality(${t.candidates}) and ${t.entryNumber} = any(${t.candidates})`)
	]
);

/**
 * One tirada of an `app` prize, committed (ADR 0026; odd/tasks/draw-room.md T8,
 * S6-S8): the units it draws, the drand quicknet round that will decide them,
 * published after this row exists, and the candidate coupons with their
 * SHA-256. Append-only; its result is the one `app_prize_draw_reveals` row
 * pointing to it. A prize has one tirada per `attempt`: the next one is drawn
 * only for units passed over after the previous one was revealed.
 */
export const appPrizeDraws = app.table(
	'app_prize_draws',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		/** The campaign round it was drawn in; its picks go public with that round's results. */
		round: integer('round').notNull(),
		/** Its place among the campaign round's prize tiradas, from 1: the public file is named by it. */
		sequence: integer('sequence').notNull(),
		prizeId: uuid('prize_id')
			.notNull()
			.references(() => prizes.id),
		/** The prize's tirada number, from 1. */
		attempt: integer('attempt').notNull(),
		/** The units it draws, ascending: the first pick goes to the first one. */
		slots: integer('slots').array().notNull(),
		/** The drand chain hash (quicknet) and the round, the first one published after the commitment. */
		drandChain: text('drand_chain').notNull(),
		drandRound: integer('drand_round').notNull(),
		/** SHA-256 of `appDrawCandidateText(candidates, entryDigits)`. */
		candidateSha256: text('candidate_sha256').notNull(),
		candidateCount: integer('candidate_count').notNull(),
		/** The eligible coupons with no award at the commitment, ascending. */
		candidates: integer('candidates').array().notNull(),
		committedAt: ts('committed_at').notNull(),
		committedBy: uuid('committed_by'),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('app_prize_draws_sequence_uq').on(t.campaignId, t.round, t.sequence),
		uniqueIndex('app_prize_draws_attempt_uq').on(t.prizeId, t.attempt),
		/** What a reveal's composite key points to, so its drand round is the committed one. */
		unique('app_prize_draws_drand_round_uq').on(t.id, t.drandRound),
		check(
			'app_prize_draws_numbers_check',
			sql`${t.round} >= 1 and ${t.sequence} >= 1 and ${t.attempt} >= 1 and ${t.drandRound} >= 1 and cardinality(${t.slots}) >= 1 and 1 <= all(${t.slots})`
		),
		check('app_prize_draws_candidates_check', sql`${t.candidateCount} >= 1 and ${t.candidateCount} = cardinality(${t.candidates}) and ${t.candidateSha256} ~ '^[0-9a-f]{64}$'`)
	]
);

/** A pick of a revealed tirada: the unit and the coupon it got, in the order drawn. */
export interface AppPrizePick {
	slot: number;
	entryNumber: number;
}

/**
 * The result of one committed tirada (ADR 0026): the drand round as fetched and
 * verified (BLS signature, randomness = SHA-256 of it) and the picks
 * `drawFromBeacon` derives from it. Append-only and one per tirada; its drand
 * round is the committed one (composite key).
 */
export const appPrizeDrawReveals = app.table(
	'app_prize_draw_reveals',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		drawId: uuid('draw_id').notNull(),
		drandRound: integer('drand_round').notNull(),
		signature: text('signature').notNull(),
		randomness: text('randomness').notNull(),
		picks: jsonb('picks').$type<AppPrizePick[]>().notNull(),
		revealedAt: ts('revealed_at').notNull(),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('app_prize_draw_reveals_draw_uq').on(t.drawId),
		foreignKey({ name: 'app_prize_draw_reveals_draw_fk', columns: [t.drawId, t.drandRound], foreignColumns: [appPrizeDraws.id, appPrizeDraws.drandRound] }),
		check('app_prize_draw_reveals_beacon_check', sql`${t.randomness} ~ '^[0-9a-f]{64}$' and ${t.signature} ~ '^[0-9a-f]+$' and jsonb_typeof(${t.picks}) = 'array'`)
	]
);

/**
 * A prize unit declared void ("desierto") because nobody can win it any more:
 * vacant after the in-app draw ran out of coupons, or every recorded person
 * declined (ADR 0024 §7; odd/tasks/owner-feedback-2026-11-11b.md T13, L18).
 * Append-only and one per unit: it resolves the unit, so the campaign can finish.
 */
export const prizeSlotVoids = app.table(
	'prize_slot_voids',
	{
		id: id(),
		organizationId: organizationId(),
		campaignId: uuid('campaign_id')
			.notNull()
			.references(() => campaigns.id),
		prizeId: uuid('prize_id')
			.notNull()
			.references(() => prizes.id),
		slot: integer('slot').notNull(),
		/** The campaign round it was declared in; public with that round's results. */
		round: integer('round').notNull(),
		/** Why nobody gets the unit; public. */
		reason: text('reason').notNull(),
		declaredBy: uuid('declared_by'),
		declaredAt: ts('declared_at').notNull(),
		createdAt: createdAt()
	},
	(t) => [
		uniqueIndex('prize_slot_voids_slot_uq').on(t.prizeId, t.slot),
		index('prize_slot_voids_campaign_idx').on(t.campaignId),
		check('prize_slot_voids_slot_check', sql`${t.slot} >= 1 and ${t.round} >= 1`),
		check('prize_slot_voids_reason_check', sql`length(trim(${t.reason})) >= 5`)
	]
);

// ─── Private lookup and downloads ─────────────────────────────────────────

export const lookupChallenges = app.table('lookup_challenges', {
	id: id(),
	organizationId: organizationId(),
	/** Null when the document is unknown: the challenge exists but can never succeed. */
	contactId: uuid('contact_id').references(() => contacts.id),
	/**
	 * The request this code belongs to: one code per email the document bought with, all under the
	 * id of the first one, which the buyer gets back (owner feedback 2026-11-15b S4). Null on codes
	 * created before, which stand alone.
	 */
	groupId: uuid('group_id'),
	/** Where this code goes and what it opens: an email of the contact's orders; null is the contact's own email, which opens all. */
	email: text('email'),
	codeHash: text('code_hash').notNull(),
	attempts: integer('attempts').notNull().default(0),
	expiresAt: ts('expires_at').notNull(),
	consumedAt: ts('consumed_at'),
	createdAt: createdAt()
});

export const lookupSessions = app.table('lookup_sessions', {
	id: id(),
	organizationId: organizationId(),
	contactId: uuid('contact_id')
		.notNull()
		.references(() => contacts.id),
	/** Set when the session was opened with a receipt code: access is limited to that order. */
	orderId: uuid('order_id').references(() => orders.id),
	/** Set when opened with a code sent to another email of the contact: access is limited to the orders made with it (S4). */
	email: text('email'),
	tokenHash: text('token_hash').notNull().unique(),
	expiresAt: ts('expires_at').notNull(),
	createdAt: createdAt()
});

export const downloadGrants = app.table('download_grants', {
	id: id(),
	organizationId: organizationId(),
	orderId: uuid('order_id')
		.notNull()
		.references(() => orders.id),
	productAssetId: uuid('product_asset_id')
		.notNull()
		.references(() => productAssets.id),
	tokenHash: text('token_hash').notNull().unique(),
	expiresAt: ts('expires_at').notNull(),
	maxDownloads: integer('max_downloads').notNull().default(5),
	downloadCount: integer('download_count').notNull().default(0),
	createdAt: createdAt()
});

// ─── Live operations feed ─────────────────────────────────────────────────

/**
 * One counter per organization. Publishing an event increments it under a row
 * lock held until commit, so sequence order is commit order and a client that
 * resumes after sequence N can never miss an event numbered below N.
 */
export const opsSequences = app.table('ops_sequences', {
	organizationId: uuid('organization_id')
		.primaryKey()
		.references(() => organizations.id, { onDelete: 'restrict' }),
	lastSequence: bigint('last_sequence', { mode: 'number' }).notNull().default(0)
});

/** Change notices for the dashboard (no personal data). A trigger NOTIFYs on insert. */
export const opsEvents = app.table(
	'ops_events',
	{
		organizationId: organizationId(),
		sequence: bigint('sequence', { mode: 'number' }).notNull(),
		kind: text('kind').$type<OpsEventKind>().notNull(),
		subjectId: uuid('subject_id'),
		createdAt: createdAt()
	},
	(t) => [primaryKey({ columns: [t.organizationId, t.sequence] }), index('ops_events_created_idx').on(t.createdAt)]
);

// ─── Outbox, notifications and audit ──────────────────────────────────────

export const outboxEvents = app.table(
	'outbox_events',
	{
		id: id(),
		organizationId: organizationId(),
		topic: text('topic').notNull(),
		dedupeKey: text('dedupe_key').notNull().unique(),
		payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
		status: outboxStatus('status').notNull().default('pending'),
		attempts: integer('attempts').notNull().default(0),
		availableAt: ts('available_at').notNull().defaultNow(),
		lockedAt: ts('locked_at'),
		lockedBy: text('locked_by'),
		lastError: text('last_error'),
		processedAt: ts('processed_at'),
		createdAt: createdAt()
	},
	(t) => [index('outbox_events_pending_idx').on(t.status, t.availableAt)]
);

export const notifications = app.table('notifications', {
	id: id(),
	organizationId: organizationId(),
	contactId: uuid('contact_id').references(() => contacts.id),
	outboxEventId: uuid('outbox_event_id').references(() => outboxEvents.id),
	channel: text('channel').notNull().default('email'),
	template: text('template').notNull(),
	locale: text('locale').notNull(),
	toAddress: text('to_address').notNull(),
	status: notificationStatus('status').notNull().default('queued'),
	providerMessageId: text('provider_message_id'),
	createdAt: createdAt(),
	sentAt: ts('sent_at')
});

export const notificationAttempts = app.table('notification_attempts', {
	id: id(),
	organizationId: organizationId(),
	notificationId: uuid('notification_id')
		.notNull()
		.references(() => notifications.id),
	attempt: integer('attempt').notNull(),
	ok: boolean('ok').notNull(),
	error: text('error'),
	createdAt: createdAt()
});

/** Append-only. `organization_id` is null for platform-level actions. */
export const auditEvents = app.table(
	'audit_events',
	{
		id: id(),
		organizationId: uuid('organization_id').references(() => organizations.id),
		actorType: text('actor_type').notNull(),
		actorId: text('actor_id'),
		action: text('action').notNull(),
		targetType: text('target_type').notNull(),
		targetId: text('target_id'),
		metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
		createdAt: createdAt()
	},
	(t) => [index('audit_events_org_idx').on(t.organizationId, t.createdAt)]
);

// ─── Reference data ───────────────────────────────────────────────────────

/*
 * World locations from GeoNames (CC BY 4.0), loaded by `pnpm db:geo` (S6, ADR 0012).
 * Platform reference data, not business data: no organization_id and no RLS.
 * The app role may only read them; the owner connection writes them.
 */

export const geoCountries = app.table('geo_countries', {
	/** ISO 3166-1 alpha-2. */
	code: text('code').primaryKey(),
	iso3: text('iso3').notNull(),
	/** GeoNames' English name; the web shows the Spanish one from Intl.DisplayNames. */
	name: text('name').notNull(),
	continent: text('continent').notNull(),
	geonameId: integer('geoname_id'),
	updatedAt: updatedAt()
});

/** First-level subdivisions (provinces, states, regions). */
export const geoSubdivisions = app.table(
	'geo_subdivisions',
	{
		countryCode: text('country_code')
			.notNull()
			.references(() => geoCountries.code),
		/** GeoNames admin1 code, unique inside the country. */
		code: text('code').notNull(),
		name: text('name').notNull(),
		asciiName: text('ascii_name').notNull(),
		geonameId: integer('geoname_id'),
		updatedAt: updatedAt()
	},
	(t) => [primaryKey({ columns: [t.countryCode, t.code] })]
);

/** Cities with more than 1,000 inhabitants. `search_name` is the name without case or accents (locationSearchKey). */
export const geoCities = app.table(
	'geo_cities',
	{
		geonameId: integer('geoname_id').primaryKey(),
		countryCode: text('country_code')
			.notNull()
			.references(() => geoCountries.code),
		subdivisionCode: text('subdivision_code'),
		name: text('name').notNull(),
		asciiName: text('ascii_name').notNull(),
		searchName: text('search_name').notNull(),
		population: integer('population').notNull().default(0),
		updatedAt: updatedAt()
	},
	(t) => [
		index('geo_cities_search_idx').on(t.countryCode, t.searchName.op('text_pattern_ops')),
		index('geo_cities_subdivision_search_idx').on(t.countryCode, t.subdivisionCode, t.searchName.op('text_pattern_ops'))
	]
);
