<script lang="ts">
	import { checkoutLoaderOf, orderLinkChannels, raffleCheckoutOf, type LinkChannel } from '@sortea/domain';
	import ChannelIcon from '#lib/components/ChannelIcon.svelte';
	import DemoModeBar from '#lib/components/DemoModeBar.svelte';
	import LinkPreview from '#lib/components/LinkPreview.svelte';
	import PlatformCredit from '#lib/components/PlatformCredit.svelte';
	import RaffleButton from '#lib/components/RaffleButton.svelte';
	import { linkChannelLabels } from '#lib/link-channels.js';
	import { whatsappHref } from '#lib/whatsapp.js';
	import type { PageProps } from './$types';

	/**
	 * The link page (odd/tasks/link-page.md S1, S2): the one address the organization
	 * leaves in every network's bio. Outside the site header and footer, it shows the
	 * brand and one button per channel the organization has: the featured one first and
	 * highlighted, with the owner's badge above it, then the owner's order (S7, S8; the
	 * `links` block, by default the raffle featured). Tracking links work here like on any
	 * public page (S6, ADR 0019): `hooks.server.ts` records `?src=` and redirects. A shared
	 * link shows the page's title, its subtitle and the `links` image, else the site's (S9).
	 * The raffle link is the shared `RaffleButton`, the same as /sorteo's (odd/tasks/sorteo-route.md S2):
	 * with the direct payment on, a form POST to Mercado Pago with its loader, looking like the link to the
	 * shop (odd/tasks/direct-raffle-checkout.md S1, L4; odd/tasks/checkout-loader.md S3). With the direct payment
	 * through /sorteo, a plain link to /sorteo, where the chances are picked and paid the same way
	 * (odd/tasks/enlaces-via-sorteo.md S1).
	 */
	let { data, form }: PageProps = $props();

	type Link = { channel: LinkChannel; label: string; href: string; detail?: string; external: boolean; direct?: boolean };

	const brand = $derived(data.site?.content.brand);
	const subtitle = $derived(brand?.linksSubtitle || brand?.tagline || null);
	/** Previews need absolute addresses; library images may be site paths. */
	const shareImage = $derived.by(() => {
		const image = data.site?.content.links?.image ?? data.site?.content.seo?.image ?? null;
		return image ? new URL(image, data.origin).href : null;
	});
	/** The channel's link when the organization has it. */
	const linkOf = $derived.by(() => {
		const site = data.site;
		return (channel: LinkChannel): Link | null => {
			if (!site) return null;
			const label = linkChannelLabels[channel];
			switch (channel) {
				case 'raffle': {
					// Hidden while no campaign takes participations (odd/tasks/enlaces-via-sorteo.md S4); an API that does not say shows it.
					if (site.raffleOpen === false) return null;
					const setting = raffleCheckoutOf(site.content.links);
					const viaSorteo = setting.mode === 'direct' && setting.via === 'sorteo';
					const direct = setting.mode === 'direct' && !viaSorteo;
					return { channel, label, href: viaSorteo ? '/sorteo' : '/tienda', detail: site.closingCampaign?.title, external: false, ...(direct ? { direct } : {}) };
				}
				case 'site':
					return { channel, label, href: '/', external: false };
				case 'maps':
					return site.contact.mapsUrl ? { channel, label, href: site.contact.mapsUrl, external: true } : null;
				case 'whatsapp': {
					const href = whatsappHref(site.contact.whatsapp);
					return href ? { channel, label, href, external: true } : null;
				}
				default: {
					const href = site.social[channel];
					return href ? { channel, label, href, external: true } : null;
				}
			}
		};
	});
	const ordered = $derived(orderLinkChannels(data.site?.content.links));
	const rest = $derived(ordered.rest.flatMap((channel) => linkOf(channel) ?? []));
	/** A featured channel the organization does not have is skipped, and its badge with it. */
	const ownFeatured = $derived(ordered.featured ? linkOf(ordered.featured) : null);
	/** The raffle featured while no campaign takes participations gives its place to the next channel, without the badge (S4). */
	const raffleClosed = $derived(ordered.featured === 'raffle' && data.site?.raffleOpen === false);
	const featured = $derived(ownFeatured ?? (raffleClosed ? (rest[0] ?? null) : null));
	const links = $derived(ownFeatured || !raffleClosed ? rest : rest.slice(1));
	const badge = $derived(ownFeatured ? ordered.badge : null);
</script>

<svelte:head>
	{#if data.site}
		<title>Enlaces | {data.site.organization.name}</title>
		{#if subtitle}<meta name="description" content={subtitle} />{/if}
	{/if}
</svelte:head>

{#if data.site}
	<LinkPreview
		title="Enlaces | {data.site.organization.name}"
		description={subtitle ?? data.site.organization.name}
		url={new URL('/enlaces', data.origin).href}
		image={shareImage}
		siteName={data.site.organization.name}
	/>
{/if}

{#if data.site}
	<DemoModeBar active={data.site.complianceDemo} />
	<main id="contenido" class="page">
		<div class="column">
			<div class="brand">
				{#if brand?.logo}
					<!-- The name follows as the heading, so the logo is decorative here. -->
					<img src={brand.logo.replace(/logo\.png$/, 'logo-180.png')} alt="" width="112" height="88" />
				{/if}
				<h1>{data.site.organization.name}</h1>
				{#if subtitle}<p class="subtitle">{subtitle}</p>{/if}
			</div>

			{#snippet content(link: Link)}
				<ChannelIcon channel={link.channel} />
				<span class="label">
					{link.label}
					{#if link.detail}<span class="detail">{link.detail}</span>{/if}
				</span>
			{/snippet}

			{#snippet button(link: Link, primary: boolean)}
				{#if link.channel === 'raffle'}
					<RaffleButton direct={Boolean(link.direct)} href={link.href} {primary} refusal={form?.raffle?.message} loader={checkoutLoaderOf(data.site?.content.links)} whatsapp={data.site?.contact.whatsapp} action={link.label}>
						{@render content(link)}
					</RaffleButton>
				{:else}
					<a
						href={link.href}
						class="button {primary ? 'primary' : 'secondary'}"
						target={link.external ? '_blank' : undefined}
						rel={link.external ? 'noopener noreferrer' : undefined}
					>
						{@render content(link)}
					</a>
				{/if}
			{/snippet}

			<ul class="links">
				{#if featured}
					<li class="featured">
						<!-- odd/tasks/enlaces-via-sorteo.md S3: a blinking light before the owner's words, decorative. -->
						{#if badge}<p class="badge"><span class="light" aria-hidden="true"></span>{badge}</p>{/if}
						{@render button(featured, true)}
					</li>
				{/if}
				{#each links as link (link.channel)}
					<li>{@render button(link, false)}</li>
				{/each}
			</ul>

			<!-- Res. 424/2020: reachable from every public page (S12 of the site footer). -->
			<p class="legal"><a href="/arrepentimiento">Botón de arrepentimiento</a></p>
			<div class="credit-row"><PlatformCredit /></div>
		</div>
	</main>
{/if}

<style>
	.page {
		min-height: 100dvh;
		padding: clamp(2rem, 1.5rem + 3vw, 4rem) 1.25rem 2rem;
	}

	.column {
		display: grid;
		gap: 2rem;
		width: 100%;
		max-width: 28rem;
		margin-inline: auto;
	}

	.brand {
		display: grid;
		justify-items: center;
		gap: 0.75rem;
		text-align: center;
	}

	.brand img {
		width: 112px;
		height: auto;
	}

	h1 {
		margin: 0;
		font: 800 var(--step-3) / 1.05 var(--font-display);
	}

	.subtitle {
		margin: 0;
		max-width: 26rem;
		color: var(--muted);
		text-wrap: balance;
	}

	.links {
		display: grid;
		gap: 0.75rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	/* Full width, the icon at the start and the label centered in the remaining space; the raffle button (RaffleButton) looks like the links. */
	.links :global(.button) {
		display: grid;
		grid-template-columns: 22px minmax(0, 1fr) 22px;
		align-items: center;
		gap: 0.75rem;
		width: 100%;
		min-height: 56px;
		padding: 0.75rem 1rem;
		text-align: center;
	}

	.links :global(.button.secondary) {
		background: var(--surface);
	}

	.links :global(.button.secondary:hover) {
		border-color: var(--accent);
	}

	.links :global(.button.primary) {
		min-height: 64px;
		font-size: var(--step-1);
		box-shadow: 0 10px 28px -14px var(--accent);
	}

	/* The badge keeps some air from the button it labels (owner feedback 2026-11-17). */
	.featured {
		display: grid;
		justify-items: center;
		gap: 0.9rem;
	}

	/* A small pill above the featured button, outlined in the accent like the button it labels; the text keeps the body color for contrast. */
	.badge {
		display: inline-flex;
		align-items: center;
		gap: 0.45rem;
		margin: 0;
		padding: 0.2rem 0.75rem;
		border: 1px solid var(--accent);
		border-radius: 999px;
		font-size: var(--step--1);
		font-weight: 700;
		letter-spacing: 0.02em;
	}

	/* Blinks like a live indicator in the accent colour; still with reduced motion. */
	.light {
		flex: none;
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 50%;
		background: var(--accent);
		box-shadow: 0 0 0.4rem var(--accent);
		animation: blink 1.2s ease-in-out infinite;
	}

	@keyframes blink {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.15;
			box-shadow: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.light {
			animation: none;
		}
	}

	.label {
		display: grid;
		gap: 0.3rem;
		line-height: 1.15;
	}

	.detail {
		font-size: var(--step--1);
		font-weight: 600;
		opacity: 0.85;
	}

	.legal {
		margin: 0;
		text-align: center;
		font-size: var(--step--1);
	}

	.legal a {
		color: var(--muted);
	}

	/* The platform credit closes the page, centered under the withdrawal link. */
	.credit-row {
		margin-top: -1rem;
		text-align: center;
	}
</style>
