<script lang="ts">
	import { enhance } from '$app/forms';
	import AddNudge from '#lib/components/AddNudge.svelte';
	import ChancesBadge from '#lib/components/ChancesBadge.svelte';
	import { cardChances, type PublicChances } from '#lib/chances.js';
	import VariantChooser from '#lib/components/VariantChooser.svelte';
	import { money } from '#lib/format.js';
	import type { Product } from '#lib/server/types.js';

	let {
		product,
		campaign = null,
		chances = null,
		reveal = false,
		nudge = false
	}: {
		product: Product;
		campaign?: string | null;
		chances?: PublicChances | null;
		/** The add button is what a section link brings on screen (`data-reveal`, scrollToSection; 2026-11-15d S1). */
		reveal?: boolean;
		/** A hand invites to tap the add button on a phone (2026-11-15d S2). */
		nudge?: boolean;
	} = $props();
	const variant = $derived(product.variants[0]);
	// Products with sizes or formats open a chooser (S4) so every card keeps one layout; the price shown is the lowest.
	const hasChoices = $derived(product.variants.length > 1);
	const fromPrice = $derived(Math.min(...product.variants.map((option) => option.priceMinor)));
	const samePrice = $derived(product.variants.every((option) => option.priceMinor === fromPrice));
	const anyInStock = $derived(product.variants.some((option) => option.inStock));
	const grants = $derived(cardChances(chances, product.variants.map((option) => option.id)));
	// Adding goes to the cart without a full page load; without JavaScript the form posts as usual.
	let adding = $state(false);
	let chooser = $state<ReturnType<typeof VariantChooser>>();
	let trigger = $state<HTMLButtonElement>();
	// A long description shows its first lines with "Leer más" (raffle-upgrade L13). Without JavaScript, or
	// when it fits, it is shown whole: the clamp only applies once the browser measured it does not fit.
	let text = $state<HTMLParagraphElement>();
	let clamped = $state(false);
	let expanded = $state(false);
	$effect(() => {
		const node = text;
		if (!node) return;
		const measure = () => {
			if (expanded) return;
			node.classList.add('clamp');
			clamped = node.scrollHeight > node.clientHeight + 1;
			if (!clamped) node.classList.remove('clamp');
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		return () => observer.disconnect();
	});
</script>

<article class="card">
	<div class="media">
		<div class="art" aria-hidden="true">
			{#if product.imageUrl}
				<img src={product.imageUrl} alt="" loading="lazy" class:cover={product.kind === 'digital'} />
			{:else if product.kind === 'digital'}
				<svg viewBox="0 0 64 64"><path d="M16 6h22l12 12v40H16z" /><path d="M38 6v12h12M23 30h20M23 38h20M23 46h12" /></svg>
			{:else}
				<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" /><path d="M14 28h36v8H14z" /></svg>
			{/if}
		</div>
		{#if grants}
			<!-- Over the image, so a card with chances keeps the layout of one without (S3, S4). -->
			<div class="grants"><ChancesBadge count={grants.count} campaign={grants.campaign} lead={grants.upTo ? 'Hasta' : undefined} /></div>
		{/if}
	</div>
	<p class="kind">{product.kind === 'digital' ? 'Digital, descarga inmediata' : 'Producto físico'}</p>
	<h3>{product.name}</h3>
	<div class="about">
		<p class="description" class:clamp={clamped && !expanded} id="description-{product.id}" bind:this={text}>{product.description}</p>
		{#if clamped}
			<button
				type="button"
				class="more"
				aria-expanded={expanded}
				aria-controls="description-{product.id}"
				onclick={() => (expanded = !expanded)}>{expanded ? 'Leer menos' : 'Leer más'}</button
			>
		{/if}
	</div>
	{#if variant}
		<div class="buy">
			<span class="money price">{samePrice ? '' : 'Desde '}{money(fromPrice, variant.currency)}</span>
			{#if anyInStock && hasChoices}
				<!-- Without JavaScript the button opens the product page to choose there. -->
				<form
					class:nudged={nudge}
					method="GET"
					action="/tienda/{product.slug}"
					onsubmit={(event) => {
						event.preventDefault();
						chooser?.open();
					}}
				>
					{#if campaign}<input type="hidden" name="campaign" value={campaign} />{/if}
					<button class="button small" aria-haspopup="dialog" data-reveal={reveal || undefined} bind:this={trigger}>Agregar al carrito</button>
					{#if nudge}<AddNudge />{/if}
				</form>
				<VariantChooser bind:this={chooser} {product} {campaign} {chances} onclose={() => trigger?.focus()} />
			{:else if anyInStock}
				<form
					class:nudged={nudge}
					method="POST"
					action="/tienda?/add"
					use:enhance={() => {
						adding = true;
						return async ({ update }) => {
							await update();
							adding = false;
						};
					}}
				>
					<input type="hidden" name="variantId" value={variant.id} />
					{#if campaign}<input type="hidden" name="campaign" value={campaign} />{/if}
					<button class="button small" disabled={adding} data-reveal={reveal || undefined}>Agregar al carrito</button>
					{#if nudge}<AddNudge />{/if}
				</form>
			{:else}
				<span class="chip neutral">Sin stock</span>
			{/if}
		</div>
	{/if}
</article>

<style>
	.card {
		display: grid;
		grid-template-rows: auto auto auto 1fr auto;
		gap: 0.6rem;
		padding: 1.25rem;
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}

	.art {
		display: grid;
		place-items: center;
		aspect-ratio: 16 / 10;
		/* Keeps the box at 16:10 whatever the image's own proportions. */
		overflow: hidden;
		margin-bottom: 0.4rem;
		border-radius: var(--radius-sm);
		background:
			repeating-linear-gradient(135deg, transparent 0 14px, color-mix(in srgb, var(--text) 5%, transparent) 14px 15px),
			var(--surface-2);
	}

	.art svg {
		width: 30%;
		fill: none;
		stroke: var(--text);
		stroke-width: 2.5;
		stroke-linejoin: round;
	}

	.art img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		border-radius: inherit;
	}

	/* A digital product's image is its cover (a document page): the card shows its top, where the title is.
	   The product page shows it whole. */
	.art img.cover {
		object-position: top;
	}

	.kind {
		font-size: var(--step--1);
		color: var(--muted);
	}

	h3 {
		font-size: var(--step-2);
		text-transform: uppercase;
	}

	.description {
		color: var(--muted);
		font-size: var(--step--1);
	}

	.description.clamp {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 3;
		line-clamp: 3;
		overflow: hidden;
	}

	.more {
		margin-top: 0.2rem;
		padding: 0;
		border: 0;
		background: none;
		color: var(--text);
		font: 600 var(--step--1) / 1.4 var(--font-body);
		text-decoration: underline;
		text-underline-offset: 0.2em;
		cursor: pointer;
	}

	/* Price above a full-width button on every card, so a longer price never
	   changes the layout of one card against the others. */
	.buy {
		display: grid;
		gap: 0.75rem;
		justify-items: start;
		margin-top: 0.6rem;
	}

	.buy form,
	.buy button {
		justify-self: stretch;
	}

	.buy form {
		position: relative;
		display: grid;
		gap: 0.6rem;
	}

	.buy button {
		width: 100%;
		white-space: nowrap;
	}

	.price {
		font: 800 var(--step-2) / 1 var(--font-display);
	}

	.media {
		position: relative;
	}

	.grants {
		position: absolute;
		inset: auto 0.6rem 1rem;
		display: flex;
	}

	/* On a phone the cards are tighter, the image wider and the price and the button come right after
	   the name, before the description, so the shop's first add button shows on the first screen
	   (owner feedback 2026-11-15d S2). Nothing is hidden; the description's text is not focusable, so
	   the keyboard order stays the same. */
	@media (max-width: 600px) {
		.card {
			grid-template-rows: auto auto auto auto 1fr;
			gap: 0.4rem;
			padding: 1rem;
		}

		.about {
			order: 1;
		}

		.art {
			aspect-ratio: 2 / 1;
			margin-bottom: 0.2rem;
		}

		.grants {
			bottom: 0.6rem;
		}

		.buy {
			gap: 0.5rem;
			margin-top: 0.3rem;
		}

		/* Room for the hand that hangs below the button. */
		.buy form.nudged {
			margin-bottom: 0.6rem;
		}
	}
</style>
