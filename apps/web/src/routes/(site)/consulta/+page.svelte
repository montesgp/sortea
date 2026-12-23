<script lang="ts">
	import { formatEntryNumber, whatsappLink } from '@sortea/domain';
	import DocumentChecks from '#lib/components/DocumentChecks.svelte';
	import { documentChecks, documentField, documentFields } from '#lib/document-field.js';
	import { dateTime, money, orderStatusLabel } from '#lib/format.js';
	import SuccessNotice from '#lib/components/SuccessNotice.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const timezone = $derived(data.site?.organization.timezone ?? 'America/Argentina/Buenos_Aires');
	const verifying = $derived(form?.step === 'verify');
	// The number's example and format follow the selected type, as in the checkout (S5, owner-feedback-2026-11-12).
	let documentType = $state('DNI');
	const doc = $derived(documentField(documentType));
	// Its requirements tick green while typed, as in the checkout (owner feedback 2026-11-15b S1).
	let documentNumber = $state('');
	const docChecks = $derived(documentChecks(documentType, documentNumber));
	// A direct-link buyer without email gets no code (odd/tasks/direct-raffle-checkout.md S11). The line never
	// depends on the document or on the API's answer, so it tells nobody who bought.
	const whatsapp = $derived(
		whatsappLink(data.site?.contact.whatsapp, 'Hola, pagué desde el enlace del sorteo y no me llega el código para consultar mis compras. Les paso mi documento para que las revisen:')
	);
</script>

<svelte:head>
	<title>Consultar mis compras | {data.site?.organization.name}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<section class="container page">
	<h1>Consultar mis compras</h1>

	{#if data.result}
		<div class="head">
			<p class="lead">Hola{data.result.holder.firstName ? `, ${data.result.holder.firstName}` : ''}. {data.result.holder.scope === 'order' ? 'Estás viendo la compra del comprobante que ingresaste.' : 'Estas son tus compras.'}</p>
			<form method="POST" action="?/logout"><button class="button secondary small">Cerrar consulta</button></form>
		</div>
		{#if form?.message}<p class="notice error" role="alert">{form.message}</p>{/if}

		{#if data.result.campaigns.length}
			<section aria-labelledby="entries-title" class="block">
				<h2 id="entries-title">Tus chances</h2>
				{#each data.result.campaigns as campaign (campaign.slug)}
					<article class="panel">
						<h3><a href="/sorteos/{campaign.slug}">{campaign.title}</a></h3>
						<p class="muted small">{campaign.entries.filter((entry) => entry.status === 'eligible').length} vigentes. Cada chance es un cupón numerado: se asigna al confirmarse el pago y no cambia.</p>
						<ul class="entries">
							{#each campaign.entries as entry (entry.number)}
								<li class:void={entry.status === 'void'} title={entry.status === 'void' ? 'Anulada por reintegro' : 'Vigente'}>{formatEntryNumber(entry.number, campaign.entryDigits)}</li>
							{/each}
						</ul>
					</article>
				{/each}
			</section>
		{/if}

		<section aria-labelledby="orders-title" class="block">
			<h2 id="orders-title">Compras</h2>
			{#if data.result.orders.length === 0}
				<p class="muted">No hay compras para mostrar.</p>
			{/if}
			{#each data.result.orders as order (order.id)}
				{@const status = orderStatusLabel[order.status] ?? { label: order.status, tone: 'neutral' }}
				<article class="panel order">
					<div class="order-head">
						<div>
							<p class="code">{order.reference}</p>
							<p class="muted small">{dateTime(order.createdAt, timezone)}</p>
						</div>
						<span class="chip {status.tone}">{status.label}</span>
						<span class="money">{money(order.totalMinor, order.currency)}</span>
					</div>
					<ul class="items">
						{#each order.items as item (item.name)}
							<li>{item.name} × {item.quantity}</li>
						{/each}
					</ul>
					{#if order.coupons}
						{@const coupons = order.coupons}
						<p class="order-coupons">
							<strong>Tus chances para {coupons.campaign} ({coupons.entries.length}):</strong>
							{coupons.entries.map((entry) => `${formatEntryNumber(entry.number, coupons.entryDigits)}${entry.status === 'void' ? ' (anulada)' : ''}`).join(', ')}
						</p>
					{/if}
					{#if order.downloads.length}
						<div class="downloads">
							<!-- Plain links, like the emailed ones: a form posting the download did nothing on an iPhone (2026-11-15b S8). -->
							{#each order.downloads as download (download.assetId)}
								<a class="button download" href="/consulta/descargar/{order.id}/{download.assetId}">Descargar {download.filename}</a>
							{/each}
						</div>
					{/if}
				</article>
			{/each}
		</section>
	{:else}
		<p class="lead muted">Por tu seguridad, primero verificamos que seas vos. Nadie puede ver tus compras solo con tu número de documento.</p>
		{#if data.expired}<p class="notice">Tu consulta venció. Verificá de nuevo para continuar.</p>{/if}
		{#if form?.message && !verifying}<p class="notice error" role="alert">{form.message}</p>{/if}

		<div class="ways">
			<div class="panel">
				{#if verifying}
					<h2>Ingresá el código</h2>
					{#if form && 'error' in form && form.error}
						<p class="notice error" role="alert">{form.error}</p>
					{:else}
						<SuccessNotice>{form?.message}</SuccessNotice>
					{/if}
					<form method="POST" action="?/verify" class="stack">
						<input type="hidden" name="challengeId" value={form?.challengeId} />
						<div class="field">
							<label for="code">Código de 6 dígitos</label>
							<input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern={'[0-9]{6}'} maxlength="6" required />
						</div>
						<button class="button">Ver mis compras</button>
					</form>
					<a class="button quiet small" href="/consulta">Usar otro documento</a>
				{:else}
					<h2>Con tu documento</h2>
					<!-- Never says the code was sent: the document may have no purchases, and the API answers the same either way (FR-ENTRY-03). -->
					<p class="muted small">
						Si tu documento tiene compras, te enviamos un código a cada email que usaste al comprar. Con el código del email de tu primera compra ves todas tus compras; con el de otro email, las que hiciste con ese email.
					</p>
					<form method="POST" action="?/start" class="stack">
						<div class="row">
							<div class="field">
								<label for="documentType">Tipo</label>
								<select id="documentType" name="documentType" bind:value={documentType}>
									{#each documentFields as field (field.type)}
										<option value={field.type}>{field.label}</option>
									{/each}
								</select>
							</div>
							<div class="field">
								<label for="documentNumber">Número</label>
								<input
									id="documentNumber"
									name="documentNumber"
									class:valid={docChecks.valid}
									bind:value={documentNumber}
									inputmode={doc.inputmode}
									autocapitalize={doc.autocapitalize}
									placeholder={doc.placeholder}
									required
									aria-describedby="documentNumber-format"
								/>
								<DocumentChecks id="documentNumber-format" checks={docChecks.checks} />
							</div>
						</div>
						<button class="button">Enviarme un código</button>
					</form>
				{/if}
			</div>

			<div class="panel">
				<h2>Con tu comprobante</h2>
				<p class="muted small">El comprobante y el código de acceso aparecen al terminar la compra.</p>
				{#if form?.step === 'receipt' && form.message}<p class="notice error" role="alert">{form.message}</p>{/if}
				<form method="POST" action="?/receipt" class="stack">
					<div class="field">
						<label for="reference">Comprobante</label>
						<input id="reference" name="reference" placeholder="XX-XXXXXXXX" autocapitalize="characters" required />
					</div>
					<div class="field">
						<label for="accessCode">Código de acceso</label>
						<input id="accessCode" name="accessCode" autocapitalize="characters" autocomplete="off" required />
					</div>
					<button class="button secondary">Ver esta compra</button>
				</form>
			</div>
		</div>
		{#if whatsapp}
			<p class="help muted">¿Pagaste desde el enlace del sorteo y no te llega el código? <a href={whatsapp} target="_blank" rel="noopener noreferrer">Escribinos por WhatsApp</a> con tu documento y revisamos tus compras.</p>
		{/if}
	{/if}
</section>

<style>
	.page {
		padding-top: clamp(2.5rem, 2rem + 3vw, 5rem);
		display: grid;
		gap: 1.25rem;
	}

	h1 {
		font-size: var(--step-4);
		text-transform: uppercase;
	}

	h2 {
		font-size: var(--step-2);
		text-transform: uppercase;
		margin-bottom: 0.5rem;
	}

	h3 {
		font-size: var(--step-2);
		text-transform: uppercase;
	}

	.lead {
		font-size: var(--step-1);
		max-width: 60ch;
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		flex-wrap: wrap;
	}

	.ways {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 1.25rem;
		align-items: start;
	}

	.panel {
		display: grid;
		gap: 0.9rem;
	}

	.stack {
		display: grid;
		gap: 1rem;
	}

	.row {
		display: grid;
		grid-template-columns: 140px 1fr;
		gap: 0.75rem;
	}

	.block {
		display: grid;
		gap: 1rem;
		margin-top: 1rem;
	}

	.entries {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.entries li {
		padding: 0.35rem 0.75rem;
		border: 1px solid var(--accent);
		border-radius: var(--radius-sm);
		font: 800 var(--step-1) / 1 var(--font-display);
	}

	.entries li.void {
		border-color: var(--border);
		color: var(--muted);
		text-decoration: line-through;
	}

	.order-head {
		display: grid;
		grid-template-columns: 1fr auto auto;
		gap: 1rem;
		align-items: center;
	}

	.code {
		font: 800 var(--step-2) / 1 var(--font-display);
	}

	.order-coupons {
		margin: 0;
	}

	.items {
		margin: 0;
		padding-left: 1.1rem;
		color: var(--muted);
	}

	.downloads {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
	}

	/* Easy to tap on a phone: each file spans the row there (2026-11-15b S8). */
	.download {
		flex: 1 1 16rem;
		min-height: 3rem;
		justify-content: center;
		text-align: center;
	}

	.small {
		font-size: var(--step--1);
	}

	.help {
		max-width: 60ch;
	}

	@media (max-width: 820px) {
		.ways {
			grid-template-columns: 1fr;
		}

		.order-head {
			grid-template-columns: 1fr auto;
		}
	}
</style>
