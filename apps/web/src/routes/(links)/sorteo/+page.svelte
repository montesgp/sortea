<script lang="ts">
	import { checkoutLoaderOf, raffleCheckoutOf } from '@sortea/domain';
	import CampaignTitle from '#lib/components/CampaignTitle.svelte';
	import ChancesBadge from '#lib/components/ChancesBadge.svelte';
	import DemoModeBar from '#lib/components/DemoModeBar.svelte';
	import LinkPreview from '#lib/components/LinkPreview.svelte';
	import RaffleButton from '#lib/components/RaffleButton.svelte';
	import { badgeLabels } from '#lib/direct-options.js';
	import { dateTime, money } from '#lib/format.js';
	import { shopShareImage } from '#lib/link-preview.js';
	import type { PageProps } from './$types';

	/**
	 * /sorteo (odd/tasks/sorteo-route.md S2, S4, S5): the short address said in videos and stories. Like
	 * /enlaces, outside the site header and footer, so it is short and fast on a phone. With the direct
	 * payment on it is a chance picker that plays like a game: the campaign's title, one large card per
	 * option the API offers (a radio styled as a card: its chances on the shop's chance ticket,
	 * `ChancesBadge`, without "para <campaign>" because the campaign is the title (owner feedback 2026-11-27
	 * S2), the product name small, the price), the chosen one lit up, and one big "Pagar en Mercado Pago" button with the
	 * shop's tapping hand. The radios sit inside the raffle button's form (`RaffleButton`), so the choice is
	 * posted with the tap and the loader, the one-tap guard and the refusal are /enlaces'. No descriptions
	 * (S5 "Solo chance"); the closing date and the links go small at the bottom. Without options (the shop
	 * mode, or nothing to offer now) it shows the campaign and "Ir a la tienda"; without a campaign taking
	 * participations it says so and links to the shop. Tracking links land here like on any public page (S3).
	 *
	 * More than three options (odd/tasks/raffle-upgrade-2026-12-23.md S2) go one per row on phones and four per row on
	 * wider screens. Each shows, very small, what a bundle holds (`contents`) and the badges the API computed from the
	 * options and the paid orders, so they are always true: "Ahorrás N%" or "xN chances", "Mejor precio por chance",
	 * "La más elegida" (`badgeLabels`). Playful without casino iconography (L5): gold tickets, glow and badges.
	 */
	let { data, form }: PageProps = $props();

	const brand = $derived(data.site?.content.brand);
	const organization = $derived(data.site?.organization.name ?? '');
	const direct = $derived(raffleCheckoutOf(data.site?.content.links).mode === 'direct');
	const options = $derived(direct ? data.options : []);
	/** The middle one of three, as the reference's packages suggest; else the fewest chances. */
	// The link page's direct payment product when it is an option, else the middle of three or the first.
	const preset = $derived((options.find((option) => option.variantId === data.preset) ?? (options.length === 3 ? options[1] : options[0]))?.variantId);
	const title = $derived(data.campaign ? `${data.campaign.title} | ${organization}` : `Sorteo | ${organization}`);
	const description = $derived(data.campaign?.summary ?? `Sorteos de ${organization}.`);
	/** The shop's share image, as /tienda's (owner feedback 2026-12-04). */
	const shareImage = $derived(shopShareImage(data.site?.content.seo, data.campaign?.shareImage ?? null, data.origin));
	/** More than three: a list on phones, a grid of four on wider screens (raffle-upgrade S2). */
	const many = $derived(options.length > 3);
	/** Up to three: one column for one card, two for two, three for three. */
	const columns = $derived(many ? 'many' : options.length === 2 ? 'two' : options.length === 1 ? 'one' : 'three');
</script>

<svelte:head>
	{#if data.site}
		<title>{title}</title>
		<meta name="description" content={description} />
	{/if}
</svelte:head>

{#if data.site}
	<LinkPreview {title} {description} url={new URL('/sorteo', data.origin).href} image={shareImage} siteName={organization} />

	<DemoModeBar active={data.site.complianceDemo} />
	<main id="contenido" class="page" class:stage={options.length > 0} class:many>
		<div class="column">
			<a href="/" class="brand">
				{#if brand?.logo}
					<img src={brand.logo.replace(/logo\.png$/, 'logo-180.png')} alt="" width="72" height="56" />
				{/if}
				<span>{organization}</span>
			</a>

			{#if data.campaign && options.length > 0}
				<section class="raffle" aria-labelledby="raffle-title">
					<CampaignTitle id="raffle-title" title={data.campaign.title} />
					<div class="action">
						<RaffleButton direct refusal={form?.raffle?.message} loader={checkoutLoaderOf(data.site.content.links)} whatsapp={data.site.contact.whatsapp} nudge>
							{#snippet fields()}
								<fieldset class="picker">
									<legend class="prompt">Elegí tus chances</legend>
									<div class="options {columns}">
										{#each options as option (option.variantId)}
											{@const labels = badgeLabels(option.badges)}
											<label class="option">
												<input class="radio" type="radio" name="variantId" value={option.variantId} checked={option.variantId === preset} />
												<span class="check" aria-hidden="true">
													<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
												</span>
												<span class="ticket"><ChancesBadge count={option.chances} size="ticket" /></span>
												<span class="name">{option.name}</span>
												{#if option.contents?.length}
													<span class="contents"><span class="visually-hidden">{'Incluye: '}</span>{option.contents.join(' + ')}</span>
												{/if}
												{#if labels.length > 0}
													<span class="badges">
														{#each labels as badge (badge.kind)}<span class="badge {badge.kind}">{badge.text}</span>{/each}
													</span>
												{/if}
												<span class="price">{money(option.unitPriceMinor, option.currency)}</span>
											</label>
										{/each}
									</div>
								</fieldset>
							{/snippet}
							Pagar en Mercado Pago
						</RaffleButton>
					</div>
					<div class="fine">
						<p>Cierra el {dateTime(data.campaign.closesAt, data.site.organization.timezone)}</p>
						<a href="/sorteos/{data.campaign.slug}">Ver premios y bases</a>
					</div>
				</section>
			{:else if data.campaign}
				<section class="raffle" aria-labelledby="raffle-title">
					<h1 id="raffle-title">{data.campaign.title}</h1>
					<p class="summary">{data.campaign.summary}</p>
					<p class="closes">Cierra el {dateTime(data.campaign.closesAt, data.site.organization.timezone)}</p>
					<div class="action">
						<RaffleButton direct={false}>Ir a la tienda</RaffleButton>
						<!-- A refused payment can come back to a page with nothing left to offer: it still says why. -->
						{#if form?.raffle?.message}
							<p class="notice error" role="alert">{form.raffle.message}</p>
						{/if}
					</div>
					<a href="/sorteos/{data.campaign.slug}" class="more">Ver premios y bases</a>
				</section>
			{:else}
				<section class="raffle">
					<p class="empty">No hay un sorteo recibiendo participaciones ahora</p>
					<a href="/tienda" class="button secondary">Ir a la tienda</a>
				</section>
			{/if}

			<!-- Res. 424/2020: reachable from every public page (S12 of the site footer). -->
			<p class="legal"><a href="/arrepentimiento">Botón de arrepentimiento</a></p>
		</div>
	</main>
{/if}

<style>
	.page {
		min-height: 100dvh;
		padding: clamp(1.5rem, 1rem + 3vw, 3.5rem) 1.25rem 2rem;
	}

	/* The picker plays on a stage: a pool of the organization's accent behind the title and the cards. */
	.stage {
		background: radial-gradient(120% 60% at 50% 18%, color-mix(in srgb, var(--accent) 16%, transparent), transparent 70%);
	}

	.column {
		display: grid;
		gap: 2rem;
		width: 100%;
		max-width: 28rem;
		margin-inline: auto;
	}

	.stage .column {
		gap: 1.5rem;
		max-width: 34rem;
	}

	/* Many options: room for a grid of four on wider screens, with the button keeping a phone's width. */
	@media (min-width: 48rem) {
		.stage.many .column {
			max-width: 58rem;
		}

		.stage.many .action :global(.nudged) {
			justify-self: center;
			width: min(100%, 30rem);
		}
	}

	.brand {
		display: grid;
		justify-items: center;
		gap: 0.5rem;
		color: inherit;
		font-weight: 700;
		text-align: center;
		text-decoration: none;
	}

	.brand img {
		width: 72px;
		height: auto;
	}

	.stage .brand {
		gap: 0.25rem;
		font-size: var(--step--1);
	}

	.stage .brand img {
		width: 56px;
	}

	.raffle {
		display: grid;
		gap: 0.9rem;
		text-align: center;
	}

	h1 {
		margin: 0;
		font: 800 var(--step-4) / 1.02 var(--font-display);
		text-wrap: balance;
	}

	.summary,
	.empty {
		margin: 0;
		color: var(--muted);
		text-wrap: balance;
	}

	.empty {
		font-size: var(--step-1);
	}

	.closes {
		margin: 0;
		font-size: var(--step--1);
		color: var(--muted);
	}

	/* The button fills the column, at least as tall as /enlaces' featured one. */
	.action :global(.button) {
		width: 100%;
		min-height: 64px;
		font-size: var(--step-1);
		box-shadow: 0 10px 28px -14px var(--accent);
	}

	.stage .action :global(.button) {
		min-height: 76px;
		font: 800 clamp(1.2rem, 1rem + 1.4vw, 1.6rem) / 1.1 var(--font-display);
		box-shadow: 0 14px 36px -12px var(--accent);
	}

	/* Room on the left for the shop's hand, shown on phones only (AddNudge). */
	@media (max-width: 600px) {
		.stage .action :global(.button) {
			padding-inline: 3rem 1rem;
		}
	}

	/* A narrow column (a small phone, or a larger system font, which grows every rem) keeps the button's text
	   on one line beside the hand, its size following the column (odd/tasks/hotfix-2026-12-20.md S1). */
	@container action (width < 22rem) {
		.stage .action :global(.button) {
			padding-inline: 2.75rem 0.6rem;
			font-size: min(1.6rem, 7.4cqi);
			white-space: nowrap;
		}
	}

	.action {
		display: grid;
		gap: 0.75rem;
		margin-top: 0.5rem;
	}

	.stage .action {
		container: action / inline-size;
	}

	.stage .action :global(form) {
		display: grid;
		gap: 1.5rem;
	}

	/* The options. */
	.picker {
		container: picker / inline-size;
		min-width: 0;
		margin: 0;
		padding: 0;
		border: 0;
	}

	.prompt {
		margin: 0 auto 0.9rem;
		padding: 0;
		color: var(--muted);
		font-weight: 700;
	}

	.options {
		display: grid;
		gap: 0.65rem;
	}

	.options.one {
		grid-template-columns: minmax(0, 14rem);
		justify-content: center;
	}

	.options.two {
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}

	.options.three {
		grid-template-columns: repeat(3, minmax(0, 1fr));
	}

	.options.many {
		grid-template-columns: minmax(0, 1fr);
		gap: 0.5rem;
	}

	@container picker (width >= 40rem) {
		.options.many {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 0.75rem;
		}
	}

	/* A card: the shop's chance ticket on top, the product and its price below. The gold is the badge's
	   (ChancesBadge): a tenant theme may set --chances and --chances-text. */
	.option {
		--gold: var(--chances, #ffc93c);
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.6rem;
		min-height: 11.5rem;
		padding: 0.6rem 0.5rem 0.9rem;
		color: var(--text);
		background: linear-gradient(180deg, var(--surface), color-mix(in srgb, var(--surface) 70%, var(--bg)));
		border: 2px solid var(--border);
		border-radius: var(--radius);
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	/* The native radio stays for the keyboard (arrow keys) and screen readers; the card shows it. */
	.radio {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: 0;
		opacity: 0;
		pointer-events: none;
	}

	/* The ticket is the shop's badge as it is. A card not chosen steps back as a whole (dimmer, a little
	   smaller), so the gold ticket keeps its design either way. */
	.ticket {
		display: flex;
		width: 100%;
		opacity: 0.6;
		transform: scale(0.94);
	}

	/* A long product name takes two lines at most, centred in the room the card has left. */
	.name {
		display: -webkit-box;
		margin-block: auto;
		overflow: hidden;
		color: var(--muted);
		font-size: var(--step--1);
		line-height: 1.25;
		text-wrap: balance;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
	}

	.price {
		color: var(--muted);
		font-weight: 800;
		font-variant-numeric: tabular-nums;
	}

	/* What a bundle holds, in miniature: one quiet line that never competes with the chances or the price. */
	.contents {
		display: block;
		max-width: 100%;
		overflow: hidden;
		color: var(--muted);
		font-size: 0.7rem;
		line-height: 1.25;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	/* The badges: small labels, each kind its own colour, the multiplier in the tickets' gold. */
	.badges {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0.25rem;
	}

	.badge {
		padding: 0.12rem 0.45rem;
		border: 1px solid transparent;
		border-radius: 999px;
		font-size: 0.68rem;
		font-weight: 800;
		line-height: 1.3;
		white-space: nowrap;
	}

	.badge.multiplier {
		color: var(--chances-text, #231a00);
		background-color: var(--gold);
	}

	.badge.savings {
		color: var(--success);
		border-color: color-mix(in srgb, var(--success) 60%, transparent);
		background-color: color-mix(in srgb, var(--success) 12%, transparent);
	}

	.badge.best {
		color: var(--accent-text, #fff);
		background-color: var(--accent);
	}

	.badge.popular {
		color: var(--text);
		border-color: color-mix(in srgb, var(--text) 55%, transparent);
	}

	/* The chosen card lights up: gold rim, the ticket at full strength and a glow around it, and a check so
	   the choice does not rest on color alone. */
	.check {
		position: absolute;
		top: -0.65rem;
		right: -0.45rem;
		z-index: 1;
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		color: var(--chances-text, #231a00);
		background: var(--gold);
		border-radius: 50%;
		box-shadow: 0 0 0 3px var(--bg);
		opacity: 0;
		transform: scale(0.4);
	}

	.check svg {
		width: 1rem;
		height: 1rem;
		fill: none;
		stroke: currentColor;
		stroke-width: 3;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.option:has(.radio:checked) {
		border-color: var(--gold);
		transform: translateY(-4px);
		box-shadow:
			0 0 0 1px var(--gold),
			0 0 26px -2px color-mix(in srgb, var(--gold) 70%, transparent),
			0 18px 40px -18px var(--accent);
	}

	/* The sibling selectors light the ticket, the name, the price and the check where `:has()` is missing;
	   the card's rim and glow need `:has()`. */
	.radio:checked ~ .ticket,
	.option:has(.radio:checked) .ticket {
		opacity: 1;
		transform: none;
	}

	.radio:checked ~ .name,
	.option:has(.radio:checked) .name,
	.radio:checked ~ .contents,
	.option:has(.radio:checked) .contents,
	.radio:checked ~ .price,
	.option:has(.radio:checked) .price {
		color: var(--text);
	}

	.radio:checked ~ .check,
	.option:has(.radio:checked) .check {
		opacity: 1;
		transform: none;
	}

	.option:has(.radio:focus-visible) {
		outline: 3px solid var(--accent);
		outline-offset: 3px;
	}

	/* Without `:has()` the focus ring goes around the ticket. */
	.radio:focus-visible ~ .ticket {
		outline: 3px solid var(--accent);
		outline-offset: 2px;
	}

	@supports selector(:has(*)) {
		.radio:focus-visible ~ .ticket {
			outline: none;
		}
	}

	@media (hover: hover) {
		.option:hover {
			border-color: color-mix(in srgb, var(--gold) 55%, var(--border));
		}
	}

	/* Where the cards would be narrower than their tickets (a small phone, or a larger system font: the width
	   is in rem, which grows with it), one row per option: the ticket on the left, the product and its price
	   beside it. The rows stay short, so the options and the button share the first screen
	   (odd/tasks/hotfix-2026-12-20.md S1). */
	@container picker (width < 22rem) {
		.options.two,
		.options.three {
			grid-template-columns: minmax(0, 1fr);
			gap: 0.6rem;
		}

		.options.two .option,
		.options.three .option {
			display: grid;
			grid-template: 'ticket name' auto 'ticket contents' auto 'ticket badges' auto 'ticket price' auto / 4.4rem minmax(0, 1fr);
			align-items: center;
			justify-items: start;
			gap: 0.1rem 0.85rem;
			min-height: 0;
			padding: 0.4rem 1rem 0.4rem 0.4rem;
			text-align: left;
		}

		.options:not(.one) .ticket {
			grid-area: ticket;
		}

		.options:not(.one) .ticket :global(.chances-badge) {
			min-height: 0;
			padding: 0.3rem 0.25rem;
			gap: 0;
		}

		.options:not(.one) .ticket :global(.count) {
			font-size: 1.6rem;
		}

		.options:not(.one) .ticket :global(svg) {
			display: none;
		}

		.options.two .name,
		.options.three .name {
			grid-area: name;
			align-self: end;
			max-width: 100%;
			margin: 0;
			-webkit-line-clamp: 1;
			line-clamp: 1;
		}

		.options.two .contents,
		.options.three .contents {
			grid-area: contents;
		}

		.options.two .badges,
		.options.three .badges {
			grid-area: badges;
			justify-content: start;
			max-width: 100%;
		}

		.options.two .ticket :global(.unit),
		.options.three .ticket :global(.unit) {
			font-size: 0.6rem;
			letter-spacing: 0;
		}

		/* Only the price badge fits beside a ticket this narrow; the others show on wider screens. */
		.options.two .badge + .badge,
		.options.three .badge + .badge {
			display: none;
		}

		.options.two .badge,
		.options.three .badge {
			max-width: 100%;
			overflow: hidden;
			font-size: 0.62rem;
			text-overflow: ellipsis;
		}

		.options.two .price,
		.options.three .price {
			grid-area: price;
			align-self: start;
			white-space: nowrap;
		}
	}

	/* Many options on a phone: one short row each, so all of them and the button fit. The ticket on the left, the
	   name, the contents and the badges in the middle, centred as a group, the price on the right. */
	@container picker (width < 40rem) {
		.options.many .option {
			display: grid;
			grid-template:
				'ticket . price' 1fr
				'ticket name price' auto
				'ticket contents price' auto
				'ticket badges price' auto
				'ticket . price' 1fr
				/ 4.6rem minmax(0, 1fr) auto;
			align-items: center;
			justify-items: start;
			gap: 0 0.75rem;
			min-height: 3.4rem;
			padding: 0.3rem 0.85rem 0.3rem 0.3rem;
			text-align: left;
		}

		.options.many .ticket {
			grid-area: ticket;
			align-self: stretch;
		}

		.options.many .ticket :global(.chances-badge) {
			min-height: 0;
			padding: 0.25rem;
			gap: 0;
		}

		.options.many .ticket :global(.count) {
			font-size: 1.5rem;
		}

		.options.many .ticket :global(.unit) {
			font-size: 0.62rem;
		}

		.options.many .ticket :global(svg) {
			display: none;
		}

		.options.many .name {
			grid-area: name;
			max-width: 100%;
			margin: 0;
			font-weight: 700;
			-webkit-line-clamp: 1;
			line-clamp: 1;
		}

		.options.many .contents {
			grid-area: contents;
		}

		.options.many .badges {
			grid-area: badges;
			justify-content: start;
			margin-top: 0.2rem;
		}

		.options.many .badge {
			padding-block: 0.05rem;
		}

		.options.many .price {
			grid-area: price;
			font: 800 var(--step-0) / 1 var(--font-display);
			white-space: nowrap;
		}

		.options.many .check {
			top: 50%;
			right: auto;
			left: -0.55rem;
			margin-top: -0.8rem;
		}

		.options.many .option:has(.radio:checked) {
			transform: scale(1.015);
		}
	}

	/* A very narrow list (a small phone, or a larger system font): the price goes under the name, and a long badge
	   wraps instead of pushing the page sideways. */
	@container picker (width < 19rem) {
		.options.many .option {
			grid-template:
				'ticket .' 1fr
				'ticket name' auto
				'ticket contents' auto
				'ticket badges' auto
				'ticket price' auto
				'ticket .' 1fr
				/ 3.4rem minmax(0, 1fr);
			column-gap: 0.6rem;
		}

		.options.many .ticket :global(.count) {
			font-size: 1.15rem;
		}

		.options.many .ticket :global(.unit) {
			font-size: 0.5rem;
			letter-spacing: 0;
		}

		.options.many .name {
			line-height: 1.15;
			-webkit-line-clamp: 2;
			line-clamp: 2;
		}

		.options.many .price {
			margin-top: 0.3rem;
		}

		.options.many .badge {
			max-width: 100%;
			border-radius: 0.5rem;
			white-space: normal;
		}
	}

	/* On a phone the brand and the title step back so the list and the button share the first screen. */
	@media (max-width: 40rem) {
		.stage.many {
			padding-top: 1rem;
		}

		.stage.many .brand span {
			display: none;
		}

		.stage.many .brand img {
			width: 40px;
		}

		.stage.many .column {
			gap: 0.75rem;
		}

		.stage.many .raffle {
			gap: 0.5rem;
		}

		.stage.many :global(.campaign-title) {
			font-size: clamp(1.9rem, 1.3rem + 3.6vw, 2.4rem);
		}

		.stage.many .prompt {
			margin-bottom: 0.5rem;
		}

		.stage.many .options {
			gap: 0.4rem;
		}

		.stage.many .action :global(form) {
			gap: 1rem;
		}
	}

	/* Below the button, small: when it closes and the rules. */
	.fine {
		display: grid;
		justify-items: center;
		gap: 0.35rem;
		margin-top: 0.75rem;
		font-size: var(--step--1);
		color: var(--muted);
	}

	.fine p {
		margin: 0;
	}

	.more,
	.fine a,
	.legal a {
		font-size: var(--step--1);
		color: var(--muted);
	}

	.legal {
		margin: 0;
		text-align: center;
	}

	@media (prefers-reduced-motion: no-preference) {
		/* One moment on arrival: the cards are dealt onto the table. */
		.option {
			animation: deal 520ms var(--ease-out) backwards;
			transition:
				transform 220ms var(--ease-out),
				box-shadow 220ms var(--ease-out),
				border-color 160ms;
		}

		.option:nth-child(2) {
			animation-delay: 80ms;
		}

		.option:nth-child(3) {
			animation-delay: 160ms;
		}

		.option:nth-child(n + 4) {
			animation-delay: 240ms;
		}

		.ticket,
		.check {
			transition:
				opacity 200ms,
				transform 260ms cubic-bezier(0.3, 1.6, 0.5, 1);
		}

		/* Picking a card answers: its number pops and the glow breathes. The badge's own light sweep runs on
		   the chosen ticket only, so three tickets do not shine at once. */
		.option:has(.radio:checked) .ticket :global(.count) {
			animation: pop 420ms cubic-bezier(0.3, 1.6, 0.5, 1) both;
		}

		.option:not(:has(.radio:checked)) .ticket :global(.chances-badge::after) {
			animation: none;
		}

		/* The chosen option's price badge catches the light once: what the choice earns. */
		.option:has(.radio:checked) .badge.multiplier,
		.option:has(.radio:checked) .badge.savings {
			background-image: linear-gradient(110deg, transparent 30%, rgb(255 255 255 / 0.55) 50%, transparent 70%);
			background-repeat: no-repeat;
			background-size: 250% 100%;
			animation: shine 900ms 200ms var(--ease-out) both;
		}

		.option:has(.radio:checked)::before {
			content: '';
			position: absolute;
			inset: -2px;
			border-radius: inherit;
			box-shadow: 0 0 34px 2px color-mix(in srgb, var(--gold) 55%, transparent);
			animation: breathe 2.4s ease-in-out infinite;
			pointer-events: none;
		}
	}

	@keyframes deal {
		from {
			opacity: 0;
			transform: translateY(18px) rotate(-2deg) scale(0.94);
		}
	}

	@keyframes pop {
		from {
			transform: scale(0.6);
			opacity: 0;
		}
	}

	@keyframes shine {
		from {
			background-position: 120% 0;
		}
		to {
			background-position: -120% 0;
		}
	}

	@keyframes breathe {
		0%,
		100% {
			opacity: 0.35;
		}
		50% {
			opacity: 1;
		}
	}
</style>
