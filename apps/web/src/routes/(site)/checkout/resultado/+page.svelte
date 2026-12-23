<script lang="ts">
	import { formatEntryNumber, whatsappLink } from '@sortea/domain';
	import { onMount } from 'svelte';
	import { refreshAll } from '$app/navigation';
	import { clearCheckoutDraft } from '#lib/checkout-draft.js';
	import AddNudge from '#lib/components/AddNudge.svelte';
	import ChancesBadge from '#lib/components/ChancesBadge.svelte';
	import CopySummary from '#lib/components/CopySummary.svelte';
	import { money, orderStatusLabel } from '#lib/format.js';
	import { STATUS_POLL } from '#lib/order-status.js';
	import { orderSummaryText } from '#lib/order-summary.js';
	import { sectionScrollTop } from '#lib/scroll-to-section.js';
	import type { PageProps } from './$types';

	// The order was handed to the payment: what was typed for it is not kept any longer.
	onMount(() => clearCheckoutDraft(localStorage));

	let { data }: PageProps = $props();
	// A refresh the API could not answer keeps showing the order this browser already saw (S7).
	let lastSeen = $state<NonNullable<PageProps['data']['order']> | null>(null);
	$effect(() => {
		if (data.order) lastSeen = data.order;
	});
	const order = $derived(data.order ?? (data.unavailable && lastSeen?.reference === data.reference ? lastSeen : null));
	const waiting = $derived(order?.status === 'pending_payment');
	const contact = $derived(data.site?.contact ?? {});
	const reference = $derived(order?.reference ?? data.reference ?? '');
	const whatsapp = $derived(whatsappLink(contact.whatsapp, `Hola, quiero revisar mi compra ${reference}`));
	// Built only when the buyer asks for it (S1).
	const summary = $derived.by(() => {
		const paid = order?.status === 'paid' ? order : null;
		if (!paid) return null;
		return () =>
			orderSummaryText({
				site: data.site?.organization.name ?? '',
				reference: paid.reference,
				createdAt: paid.createdAt,
				timezone: data.site?.organization.timezone ?? 'America/Argentina/Buenos_Aires',
				currency: paid.currency,
				totalMinor: paid.totalMinor,
				items: paid.items,
				coupons: paid.chances ? { campaign: paid.chances.campaign, entryDigits: paid.entryDigits, numbers: paid.entries } : null
			});
	});

	// A paid order with chances offers its ticket, the PNG of the purchase email, drawn again by the API from the
	// receipt this browser holds (odd/tasks/hotfix-2026-12-20.md S3, ADR 0023).
	const ticketHref = $derived(order ? `/checkout/resultado/ticket?ref=${encodeURIComponent(order.reference)}` : '');
	let ticketBlock = $state<HTMLElement>();
	let ticketLink = $state<HTMLAnchorElement>();
	let ticketBrought = false;
	// When the page shows the order paid, on arrival or once the pending poll sees the payment, the download
	// comes into view once, gliding unless motion is reduced, and the hand taps it again.
	$effect(() => {
		const block = ticketBlock;
		const link = ticketLink;
		if (!block || !link || ticketBrought) return;
		ticketBrought = true;
		// Measured once the fonts are in: the heading's display font changes how many lines it takes above.
		void document.fonts.ready.then(() => {
			if (!block.isConnected) return;
			const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
			// Below the sticky header, which takes two rows on a phone: its first line must not hide under it.
			const header = document.querySelector('header')?.getBoundingClientRect().height ?? 0;
			const top = sectionScrollTop({
				sectionTop: block.getBoundingClientRect().top + window.scrollY,
				scrollMarginTop: Math.max(parseFloat(getComputedStyle(block).scrollMarginTop) || 0, header + 16),
				revealBottom: link.getBoundingClientRect().bottom + window.scrollY,
				viewportHeight: window.innerHeight
			});
			window.scrollTo({ top, behavior: reduced ? 'instant' : 'smooth' });
			link.dispatchEvent(new CustomEvent('reveal', { bubbles: true }));
		});
	});

	// While the payment is pending, ask the server again for up to two minutes, within the API's
	// rate limit for this check; a refresh it could not answer stops asking.
	$effect(() => {
		if (!waiting || data.unavailable) return;
		let rounds = 0;
		const timer = setInterval(() => {
			rounds += 1;
			if (rounds > STATUS_POLL.rounds) clearInterval(timer);
			else refreshAll();
		}, STATUS_POLL.intervalMs);
		return () => clearInterval(timer);
	});
</script>

<svelte:head>
	<title>Estado de tu compra | {data.site?.organization.name}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<section class="container page" aria-live="polite">
	{#if !order && data.unavailable}
		<h1>No pudimos consultar el estado de tu compra ahora</h1>
		<p class="lead muted">Tu compra <strong class="nowrap">{data.reference}</strong> está guardada en este navegador. Probá de nuevo en unos minutos.</p>
		<p class="muted">Si ya pagaste, no pagues de nuevo: cuando se confirme te enviamos el comprobante por email.</p>
		<a class="button" href="/checkout/resultado?ref={encodeURIComponent(data.reference ?? '')}&consulta=1">Volver a consultar</a>
	{:else if !order}
		<h1>No encontramos tu compra en este navegador</h1>
		<p class="muted">Si ya pagaste, revisá tu email o consultá tus compras con tu documento.</p>
		<a class="button" href="/consulta">Consultar mis compras</a>
	{:else}
		{@const status = orderStatusLabel[order.status] ?? { label: order.status, tone: 'neutral' }}
		<span class="chip {status.tone}">{status.label}</span>
		{#if order.status === 'paid'}
			<!-- The opening mark is part of the text and starts where it does, like the cart's "¿" (direct-raffle-checkout S18). -->
			<h1><span class="mark">¡</span>Listo! Tu compra está confirmada</h1>
			<!-- Without an email nothing was sent (direct-raffle-checkout S6): the purchase data below is all there is. -->
			{#if order.email}<p class="lead">Te enviamos el comprobante y los enlaces de descarga a {order.email}.</p>{/if}
			<!-- Only with chances: the ticket lists them (S3, "Sin recurso solo la compra de chances"). A plain link
			     that downloads, so it works without JavaScript. -->
			{#if order.entries.length}
				<section class="ticket" aria-label="Tu ticket" bind:this={ticketBlock}>
					<p class="ticket-offer">
						{#if order.email}<strong>Ya tenés todo en tu email.</strong> También podés guardar tu ticket en el teléfono.{:else}Guardá tu ticket en el teléfono.{/if}
					</p>
					<p class="muted small">Tu ticket tiene tus chances, para que las revises el día del sorteo.</p>
					<span class="nudged">
						<a class="button primary" href={ticketHref} download="chances-{order.reference}.png" bind:this={ticketLink}>Descargar mi ticket</a>
						<AddNudge />
					</span>
					<img src={ticketHref} alt="Tu ticket con las chances de la compra {order.reference}" loading="lazy" decoding="async" />
				</section>
			{/if}
		{:else if waiting}
			<h1>Estamos esperando la confirmación de Mercado Pago</h1>
			<p class="lead muted">Si ya pagaste, suele tardar unos segundos y esta página se actualiza sola: no pagues de nuevo.</p>
			<!-- An unpaid order is never resumed: it expires on its own and a new purchase is a new order (ADR 0014 §1). -->
			<p class="muted">Si no llegaste a pagar, este pedido vence solo y no se te cobra nada. Podés hacer una compra nueva.</p>
			<a class="button" href="/tienda">Volver a la tienda</a>
		{:else if order.status === 'payment_failed'}
			<h1>El pago no se aprobó</h1>
			<p class="lead muted">No se cobró nada. Podés intentarlo de nuevo con otro medio de pago.</p>
			<a class="button" href="/tienda">Volver a la tienda</a>
		{:else if order.status === 'expired'}
			<h1>El pago no se confirmó a tiempo</h1>
			<p class="lead muted">Este pedido venció sin que nos llegara la confirmación de Mercado Pago.</p>
			<p>Si Mercado Pago te cobró, no compres de nuevo: escribinos con el comprobante {order.reference} y lo revisamos.</p>
			{#if whatsapp || contact.email}
				<div class="actions">
					{#if whatsapp}<a class="button" href={whatsapp} target="_blank" rel="noopener noreferrer">Escribinos por WhatsApp</a>{/if}
					{#if contact.email}<a class="button secondary" href="mailto:{contact.email}?subject={encodeURIComponent(`Compra ${order.reference}`)}">Escribinos por email</a>{/if}
				</div>
			{:else}
				<p class="muted">Escribinos por los canales de contacto de este sitio.</p>
			{/if}
			<p class="muted">Si no llegaste a pagar, no se te cobró nada. Podés hacer una compra nueva.</p>
			<a class="button quiet" href="/tienda">Volver a la tienda</a>
		{:else}
			<h1>Tu compra está {status.label.toLowerCase()}</h1>
		{/if}
		{#if data.unavailable}
			<p class="notice" role="status">No pudimos actualizar el estado ahora. Recargá la página en unos minutos.</p>
		{/if}

		<div class="panel receipt">
			<dl>
				<div><dt>Comprobante</dt><dd class="code">{order.reference}</dd></div>
				<div><dt>Código de acceso</dt><dd class="code">{data.accessCode}</dd></div>
				<div><dt>Total</dt><dd class="money">{money(order.totalMinor, order.currency)}</dd></div>
			</dl>
			<!-- A screenshot keeps the numbers and the code at hand; set apart so it is read first (S19). -->
			<p class="save-hint">
				<strong>Sacale una captura a esta pantalla.</strong> También podés guardar el comprobante y el código: con ellos ves esta compra desde Consultar sin recibir un email.
			</p>
			<ul>
				{#each order.items as item (item.name)}
					<li><span>{item.name} × {item.quantity}</span><span class="money">{money(item.lineTotalMinor, order.currency)}</span></li>
				{/each}
			</ul>
			{#if order.chances}<ChancesBadge count={order.chances.count} campaign={order.chances.campaign} lead={order.status === 'paid' ? 'Sumaste' : 'Esta compra suma'} size="line" />{/if}
			{#if order.entries.length}
				<div>
					<p><strong>Tus chances ({order.entries.length}):</strong> {order.entries.map((entry) => formatEntryNumber(entry, order.entryDigits)).join(', ')}</p>
					<p class="muted small">Cada chance es un cupón numerado en el sorteo.</p>
				</div>
			{/if}
			{#if summary}<CopySummary text={summary} />{/if}
		</div>
	{/if}
</section>

<style>
	.page {
		padding-top: clamp(2.5rem, 2rem + 3vw, 5rem);
		display: grid;
		gap: 1.25rem;
		justify-items: start;
		max-width: 760px;
	}

	h1 {
		font-size: var(--step-4);
		text-transform: uppercase;
	}

	/* In line with the text and raised to cap height like the uppercase letters, as the cart's "¿" (S18).
	   Inline, not inline-block: the heading's accessible name stays "¡Listo!". */
	h1 .mark {
		position: relative;
		top: -0.19em;
	}

	/* The screenshot hint stands out from the panel's quieter notes (S19). */
	.save-hint {
		margin: 0;
		padding: 0.7rem 0.9rem;
		border-left: 3px solid var(--accent);
		border-radius: 6px;
		background: color-mix(in srgb, var(--accent) 12%, transparent);
		font-size: var(--step--1);
	}

	.save-hint strong {
		color: var(--text);
	}

	.lead {
		font-size: var(--step-1);
	}

	/* The ticket's block: the offer, the download with the hand, then the image, never wider than the page (S3). */
	.ticket {
		width: 100%;
		display: grid;
		gap: 0.75rem;
		justify-items: start;
		scroll-margin-top: 5rem;
	}

	.ticket p {
		margin: 0;
	}

	.ticket-offer {
		font-size: var(--step-1);
	}

	.ticket-offer strong {
		color: var(--text);
	}

	/* The hand rests on the link, as on the shop's add button. */
	.nudged {
		position: relative;
		display: grid;
	}

	/* On a phone, where the hand shows, the text starts clear of it. */
	@media (max-width: 600px) {
		.nudged .button {
			padding-left: 2.9rem;
		}
	}

	.ticket img {
		display: block;
		width: min(100%, 24rem);
		height: auto;
		border-radius: var(--radius-sm);
		box-shadow: 0 6px 24px rgb(0 0 0 / 0.18);
	}

	.receipt {
		width: 100%;
		display: grid;
		gap: 1rem;
	}

	dl {
		margin: 0;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
		gap: 1rem;
	}

	dt {
		font-size: var(--step--1);
		color: var(--muted);
	}

	dd {
		margin: 0.2rem 0 0;
		font-weight: 700;
	}

	.code {
		font: 800 var(--step-2) / 1 var(--font-display);
		letter-spacing: 0.04em;
	}

	ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 0.5rem;
		border-top: 1px solid var(--border);
		padding-top: 1rem;
	}

	li {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
	}

	.small {
		font-size: var(--step--1);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.75rem;
	}

	.nowrap {
		white-space: nowrap;
	}
</style>
