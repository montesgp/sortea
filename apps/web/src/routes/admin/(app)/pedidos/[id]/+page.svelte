<script lang="ts">
	import { checkoutPageLabels, deviceTypeLabels, formatEntryNumber, inAppLabels, orderOriginLabels } from '@sortea/domain';
	import { afterNavigate } from '$app/navigation';
	import { dateTime, money, orderStatusLabel } from '#lib/format.js';
	import { isPlainClick, isSameList, orderAction, orderHref } from '../list-return.js';
	import SuccessNotice from '#lib/components/SuccessNotice.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const order = $derived(data.order);
	// Back to the list this order was opened from (odd/tasks/hotfix-2026-11-28.md S2). When the previous
	// page is that list, a plain click goes back in history, which also restores its scroll; otherwise, and
	// with a modifier key or the middle button (a new tab, odd/tasks/cleanup-2026-11-28.md S1), the link opens it.
	const back = $derived(data.back ?? '/admin/pedidos');
	const backQuery = $derived(data.backQuery ?? '');
	let fromList = $state(false);
	afterNavigate(({ from }) => {
		fromList = isSameList(from?.url, back);
	});
	// "Reenviar la compra" (odd/tasks/checkout-two-steps.md S5): the API checks the permission again.
	const canResend = $derived(data.session.permissions.includes('orders.resend'));
	const resendForm = $derived(form && 'action' in form && form.action === 'resend' ? form : null);
	const confirming = $derived(resendForm && 'confirm' in resendForm ? resendForm : null);
	const resendError = $derived(resendForm && 'message' in resendForm ? resendForm.message : null);

	// One tap copies the operation number to search it in the Mercado Pago account (owner request 2026-11-27).
	let copied = $state<{ id: string; ok: boolean } | null>(null);
	async function copyOperation(id: string) {
		const ok = await navigator.clipboard
			.writeText(id)
			.then(() => true)
			.catch(() => false);
		copied = { id, ok };
		setTimeout(() => (copied = copied?.id === id ? null : copied), 2000);
	}
	const typedEmail = $derived(resendForm && 'email' in resendForm ? resendForm.email : '');
	// The owner's tools (odd/tasks/order-buyer-data.md S3): the API checks orders.manage (and orders.pii for the name) again.
	// Deleting an expired order lives in the orders list (owner-feedback-2026-11-27 S1).
	const canManage = $derived(data.session.permissions.includes('orders.manage'));
	const canName = $derived(canManage && data.session.permissions.includes('orders.pii') && order.hasBuyer !== false);
	const nameForm = $derived(form && 'action' in form && form.action === 'buyerName' ? form : null);
	const nameError = $derived(nameForm && 'message' in nameForm ? nameForm.message : null);
	const typedName = $derived(nameForm && 'firstName' in nameForm ? { firstName: nameForm.firstName, lastName: nameForm.lastName } : { firstName: order.buyer.firstName, lastName: order.buyer.lastName });
	const timezone = $derived(data.session.organization.timezone);
	const status = $derived(orderStatusLabel[order.status] ?? { label: order.status, tone: 'neutral' as const });
	const consentLabel: Record<string, string> = {
		terms: 'Términos de venta',
		privacy: 'Política de privacidad',
		marketing_email: 'Novedades por email',
		// Recorded only before owner-feedback-2026-11-14 S3: winners are always published by name and city now.
		winner_publicity: 'Publicar identidad si gana (registro anterior, ya no se aplica)',
		adult_declaration: 'Declaración de mayoría de edad'
	};
	// Where a direct-link name came from (odd/tasks/order-buyer-data.md S1); a cart name, typed by the buyer, has no mark.
	const nameSourceLabel: Record<string, string> = { payer: 'según Mercado Pago', card: 'según la tarjeta', manual: 'cargado a mano' };

	// The purchase context, for platform admins only (odd/tasks/checkout-insights.md S2): the API sends none to anyone else.
	const returnStatusLabel: Record<string, string> = { approved: 'Aprobado', pending: 'Pendiente', in_process: 'En proceso', rejected: 'Rechazado', failure: 'Fallido', null: 'Sin estado' };
	function onPage(seconds: number | null): string {
		if (seconds === null) return 'Sin datos';
		if (seconds < 60) return `${seconds} s`;
		if (seconds < 3600) return `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`;
		return `${Math.floor(seconds / 3600)} h${Math.floor((seconds % 3600) / 60) ? ` ${Math.floor((seconds % 3600) / 60)} min` : ''}`;
	}
</script>

<svelte:head>
	<title>{order.reference} | Panel</title>
</svelte:head>

<a
	class="small"
	href={back}
	onclick={(event) => {
		if (!fromList || !isPlainClick(event)) return;
		event.preventDefault();
		history.back();
	}}>Volver a pedidos</a
>
<header class="head">
	<h1>{order.reference}</h1>
	<span class="chip {status.tone}">{status.label}</span>
</header>

<div class="grid">
	<section class="panel">
		<h2>Comprador</h2>
		{#if !order.piiVisible}<p class="muted small">Datos enmascarados para tu rol.</p>{/if}
		<dl>
			<div><dt>Origen</dt><dd>{orderOriginLabels[order.origin ?? 'cart']}</dd></div>
			<!-- A Mercado Pago payer may come without a name (odd/tasks/direct-raffle-checkout.md S5). -->
			<div>
				<dt>Nombre</dt>
				<dd>
					{`${order.buyer.firstName} ${order.buyer.lastName}`.trim() || 'Sin nombre'}
					{#if order.buyer.nameSource && nameSourceLabel[order.buyer.nameSource]}<span class="muted small">({nameSourceLabel[order.buyer.nameSource]})</span>{/if}
				</dd>
			</div>
			<div><dt>Documento</dt><dd>{order.buyer.document ?? '—'}</dd></div>
			<div>
				<dt>Email</dt>
				{#if order.buyerEmailMissing}
					<!-- S6: nothing was sent; the buyer kept the receipt from the return page. -->
					<dd><span class="chip warn">Sin email</span> <span class="muted small">Mercado Pago no informó un email: no se envió la compra</span></dd>
				{:else}
					<dd>{order.buyer.email || '—'}</dd>
				{/if}
			</div>
			{#if order.buyer.phone}<div><dt>Teléfono</dt><dd>{order.buyer.phone}</dd></div>{/if}
			{#if order.buyer.province}<div><dt>Ubicación</dt><dd>{order.buyer.city ? `${order.buyer.city}, ` : ''}{order.buyer.province}</dd></div>{/if}
			{#if order.buyer.address}
				<!-- Named keys: jsonb does not keep the order the address was written in. -->
				{@const address = order.buyer.address}
				<div><dt>Envío</dt><dd>{[address.street, address.city, address.province, address.postalCode].filter(Boolean).join(', ')}</dd></div>
			{/if}
		</dl>
		{#if data.named}<SuccessNotice>Nombre guardado.</SuccessNotice>{/if}
		{#if canName}
			<!-- S3: a payer Mercado Pago gave no name for, a card holder's name or a typo; the order keeps it as set by hand. -->
			<details class="edit-name" open={Boolean(nameError)}>
				<summary>Editar nombre</summary>
				{#if nameError}<p class="notice error" role="alert">{nameError}</p>{/if}
				<form method="POST" action={orderAction('buyerName', backQuery)} class="stack">
					<div class="name-fields">
						<div class="field">
							<label for="buyer-first-name">Nombre</label>
							<input id="buyer-first-name" name="firstName" autocomplete="off" maxlength="80" required value={typedName.firstName} />
						</div>
						<div class="field">
							<label for="buyer-last-name">Apellido</label>
							<input id="buyer-last-name" name="lastName" autocomplete="off" maxlength="80" required value={typedName.lastName} />
						</div>
					</div>
					<p class="muted small">Cambia el nombre de este pedido. Queda en la auditoría, sin el nombre.</p>
					<div class="actions"><button class="button small secondary">Guardar nombre</button></div>
				</form>
			</details>
		{/if}
		{#if order.piiVisible}<p class="muted small">Esta consulta quedó registrada en la auditoría.</p>{/if}
	</section>

	{#if canResend}
		<section class="panel" id="reenviar">
			<h2>Reenviar la compra</h2>
			{#if data.resent}<SuccessNotice>Listo: el email de la compra sale en unos minutos, con el comprobante, las descargas y los cupones.</SuccessNotice>{/if}
			{#if resendError}<p class="notice error" role="alert">{resendError}</p>{/if}
			{#if !order.resendable}
				<p class="muted">Esta compra no tiene un email de compra para reenviar: solo se reenvían las compras pagadas.</p>
			{:else if confirming}
				<form method="POST" action={orderAction('resend', backQuery)} class="stack">
					<input type="hidden" name="confirm" value="yes" />
					<input type="hidden" name="requestId" value={confirming.requestId} />
					{#if confirming.email}<input type="hidden" name="email" value={confirming.email} />{/if}
					<p>Vas a enviar el comprobante, las descargas y los cupones a <strong>{confirming.email || order.buyer.email}</strong>. ¿Seguimos?</p>
					{#if confirming.email}<p class="muted small">El email cambia solo en este pedido.</p>{/if}
					<div class="actions">
						<button class="button small">Sí, enviar</button>
						<a class="button small secondary" href={orderHref(order.id, backQuery)}>Cancelar</a>
					</div>
				</form>
			{:else}
				<!-- An email has no spaces to wrap at: it may break anywhere so it stays inside the card (direct-raffle-checkout S22). -->
				<p class="small current-email">Email actual: <strong>{order.buyer.email}</strong></p>
				<form method="POST" action={orderAction('resend', backQuery)} class="stack">
					<div class="field">
						<label for="resend-email">Corregir el email <span class="muted">(opcional)</span></label>
						<input id="resend-email" type="email" name="email" inputmode="email" autocomplete="off" maxlength="160" value={typedEmail} aria-describedby="resend-email-help" />
						<p class="muted small" id="resend-email-help">Si quien compró lo escribió mal, confirmá el correcto por teléfono antes de cambiarlo. Vacío, se reenvía al email actual.</p>
					</div>
					<div class="actions"><button class="button small secondary">Reenviar la compra</button></div>
				</form>
			{/if}
		</section>
	{/if}

	<section class="panel">
		<h2>Importe</h2>
		<ul class="lines">
			{#each order.items as item (item.name)}
				<li><span>{item.name} × {item.quantity}</span><span class="money">{money(item.lineTotalMinor, order.currency)}</span></li>
			{/each}
			{#if order.deliveryFeeMinor}<li><span>Envío</span><span class="money">{money(order.deliveryFeeMinor, order.currency)}</span></li>{/if}
			<li class="total"><span>Total</span><span class="money">{money(order.totalMinor, order.currency)}</span></li>
		</ul>
		<p class="muted small">Creada {dateTime(order.createdAt, timezone)}{order.paidAt ? `, pagada ${dateTime(order.paidAt, timezone)}` : ''}.</p>
	</section>

	<section class="panel">
		<h2>Pagos de Mercado Pago</h2>
		{#if order.payments.length === 0}
			<p class="muted">Todavía no llegó ninguna notificación de pago.</p>
		{:else}
			<ul class="lines">
				{#each order.payments as payment (payment.providerPaymentId)}
					<li>
						<span><span class="payment-id" title={payment.providerPaymentId}>#{payment.providerPaymentId}</span> <span class="muted small">{payment.status}{payment.statusDetail ? ` (${payment.statusDetail})` : ''}</span></span>
						<span class="money">{money(payment.amountMinor, order.currency)}</span>
					</li>
					{#if payment.operationId}
						<!-- odd/tasks/order-buyer-data.md S2: the number to search in the Mercado Pago account's activity. -->
						<li class="operation-line">
							<span class="muted small">N.º de operación de Mercado Pago</span>
							<span class="operation-value">
								<code class="operation">{payment.operationId}</code>
								<button type="button" class="copy" aria-label="Copiar el número de operación {payment.operationId}" title="Copiar" onclick={() => copyOperation(payment.operationId!)}>
									<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
								</button>
								<span class="copied small" role="status">{copied?.id === payment.operationId ? (copied.ok ? 'Copiado' : 'No se pudo copiar: seleccioná el número') : ''}</span>
							</span>
						</li>
					{/if}
				{/each}
			</ul>
		{/if}
	</section>

	<section class="panel">
		<h2>Participaciones</h2>
		{#if order.entries.length === 0}
			<p class="muted">Esta compra no generó participaciones.</p>
		{:else}
			<div class="coupons">
				{#if order.campaignTitle}<p class="coupons-label"><strong>Cupones de {order.campaignTitle} ({order.entries.length}):</strong></p>{/if}
				<p class="coupons-numbers">{order.entries.map((entry) => `${formatEntryNumber(entry.number, order.entryDigits)}${entry.status === 'void' ? ' (anulada)' : ''}`).join(', ')}</p>
			</div>
		{/if}
		<h2 class="spaced">Consentimientos</h2>
		<ul class="lines">
			{#each order.consents as consent (consent.purpose)}
				<li class="consent"><span>{consentLabel[consent.purpose] ?? consent.purpose}</span><span class="chip {consent.granted ? 'ok' : 'neutral'}">{consent.granted ? 'Otorgado' : 'No otorgado'}</span></li>
			{/each}
		</ul>
	</section>

	{#if order.checkoutContext}
		{@const context = order.checkoutContext}
		{@const place = [context.city, context.region, context.country].filter(Boolean).join(', ')}
		<!-- The whole row of the grid, its fields side by side, so it reads without scrolling (S5). -->
		<section class="panel context-panel">
			<!-- Collapsed: it is for reviewing why a purchase did not convert, not for every visit (S2). -->
			<details class="checkout-context">
				<summary>Contexto de la compra (sysadmin)</summary>
				<dl class="context-fields">
					<div><dt>Página</dt><dd>{checkoutPageLabels[context.page] ?? context.page}</dd></div>
					<div><dt>Sitio de origen</dt><dd>{context.referrerHost ?? 'Sin datos'}</dd></div>
					<div><dt>App</dt><dd>{context.inApp ? inAppLabels[context.inApp] : 'Navegador del sistema'}</dd></div>
					<div><dt>Navegador</dt><dd>{context.browser ?? 'Sin datos'}</dd></div>
					<div><dt>Dispositivo</dt><dd>{context.device ? deviceTypeLabels[context.device] : 'Sin datos'}</dd></div>
					<div><dt>Sistema</dt><dd>{context.os ?? 'Sin datos'}</dd></div>
					<!-- The address and the city are erased 90 days after the purchase (S4). -->
					<div><dt>Dirección IP</dt><dd>{context.ipAddress ?? 'Sin datos'}</dd></div>
					<div>
						<dt>Ubicación aproximada</dt>
						<dd>
							{place || 'Sin datos'}
							<!-- DB-IP Lite is CC BY 4.0: the attribution goes next to the location it gives. -->
							<span class="muted small attribution">Ubicación aproximada por <a href="https://db-ip.com" rel="noopener noreferrer" target="_blank">IP Geolocation by DB-IP</a></span>
						</dd>
					</div>
					<div><dt>Tiempo en la página</dt><dd>{onPage(context.secondsOnPage)}</dd></div>
					<div>
						<dt>Volvió de Mercado Pago</dt>
						<dd>
							{#if context.returnedAt}
								{dateTime(context.returnedAt, timezone)}{context.returnStatus ? ` · ${returnStatusLabel[context.returnStatus] ?? context.returnStatus}` : ''} · {context.returnCount === 1 ? '1 vez' : `${context.returnCount} veces`}
							{:else}
								No volvió
							{/if}
						</dd>
					</div>
					<!-- Back on /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md S2). -->
					<div>
						<dt>Volvió sin pagar</dt>
						<dd>{context.pickerReturns === 0 ? 'No' : context.pickerReturns === 1 ? '1 vez' : `${context.pickerReturns} veces`}</dd>
					</div>
					<div class="wide"><dt>User agent</dt><dd><code class="user-agent">{context.userAgent ?? 'Sin datos'}</code></dd></div>
				</dl>
			</details>
		</section>
	{/if}

	{#if order.person}
		<!-- odd/tasks/direct-raffle-checkout.md S13: the same person (same document) across receipts, read-only; only with orders.pii. -->
		{@const person = order.person}
		<section class="panel person">
			<h2>Todas sus chances</h2>
			{#if person.chances.length === 0}
				<p class="muted">Esta persona no tiene chances vigentes.</p>
			{:else}
				<ul class="chances">
					{#each person.chances as campaign (campaign.campaignId)}
						<li class="coupons">
							<p class="coupons-label"><strong>{campaign.campaignTitle}: {campaign.count} {campaign.count === 1 ? 'chance' : 'chances'}:</strong></p>
							<p class="coupons-numbers">{campaign.numbers.map((number) => formatEntryNumber(number, campaign.entryDigits)).join(', ')}</p>
						</li>
					{/each}
				</ul>
			{/if}
			<p class="muted small">Suma los cupones vigentes de todas las compras con el mismo documento, esta incluida.</p>

			<h2 class="spaced">Otras compras de esta persona ({person.otherOrders.length})</h2>
			<!-- Why a purchase with the same email may not be here (S24, ADR 0027): the person is the document. -->
			<p class="person-rule muted small">
				<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2" /><path d="M12 11v6M12 7.5v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
				<span>Son las compras con el mismo documento: el DNI de la persona, aunque llegue como CUIT o CUIL. Un mismo email con otro documento se cuenta como otra persona: el email lo escribe quien compra y una familia puede compartirlo.</span>
			</p>
			{#if person.otherOrders.length === 0}
				<p class="muted">No tiene otras compras.</p>
			{:else}
				{#if person.otherOrdersTruncated}<p class="muted small">Se muestran las 50 más recientes.</p>{/if}
				{#each person.otherOrders as other (other.id)}
					{@const otherStatus = orderStatusLabel[other.status] ?? { label: other.status, tone: 'neutral' as const }}
					<details class="other">
						<summary>
							<a href={orderHref(other.id, backQuery)}>{other.reference}</a>
							<span class="muted small">{dateTime(other.createdAt, timezone)} · {orderOriginLabels[other.origin ?? 'cart']}</span>
							<span class="chip {otherStatus.tone}">{otherStatus.label}</span>
							<span class="money">{money(other.totalMinor, other.currency)}</span>
						</summary>
						<ul class="items">
							{#each other.items as item (item.name)}
								<li>{item.name} × {item.quantity}</li>
							{/each}
						</ul>
						{#if other.entries.length}
							<div class="coupons small">
								{#if other.campaignTitle}<p class="coupons-label"><strong>Cupones de {other.campaignTitle} ({other.entries.length}):</strong></p>{/if}
								<p class="coupons-numbers">{other.entries.map((entry) => `${formatEntryNumber(entry.number, other.entryDigits)}${entry.status === 'void' ? ' (anulada)' : ''}`).join(', ')}</p>
							</div>
						{:else}
							<p class="muted small">Sin participaciones.</p>
						{/if}
					</details>
				{/each}
			{/if}
		</section>
	{/if}
</div>

<style>
	.head {
		display: flex;
		align-items: center;
		gap: 1rem;
		margin: 0.75rem 0 1.5rem;
	}

	h1 {
		font-size: var(--step-4);
	}

	h2 {
		font-size: var(--step-1);
		text-transform: uppercase;
		margin-bottom: 0.75rem;
	}

	.spaced {
		margin-top: 1.5rem;
	}

	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(320px, 100%), 1fr));
		gap: 1rem;
	}

	/* A card never grows past its track: long ids wrap inside it (S4). */
	.grid > .panel {
		min-width: 0;
	}

	dl {
		margin: 0;
		display: grid;
		gap: 0.6rem;
	}

	dt {
		font-size: var(--step--1);
		color: var(--muted);
	}

	dd {
		margin: 0;
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.lines {
		list-style: none;
		margin: 0 0 0.75rem;
		padding: 0;
		display: grid;
		gap: 0.5rem;
	}

	.lines li {
		display: flex;
		justify-content: space-between;
		gap: 1rem;
	}

	.lines li > :first-child {
		min-width: 0;
		overflow-wrap: anywhere;
	}

	/* Amounts and chips keep their width; the text beside them wraps instead. */
	.lines li > :last-child {
		flex-shrink: 0;
		white-space: nowrap;
	}

	.total {
		border-top: 1px solid var(--border);
		padding-top: 0.5rem;
		font-weight: 800;
	}

	.small {
		font-size: var(--step--1);
	}

	/* One click or tap selects the whole number, ready to copy. */
	.operation {
		user-select: all;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}

	.lines li.operation-line {
		align-items: center;
		margin-top: -0.35rem;
	}

	.operation-value {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
	}

	/* A 32 px target, quiet until hovered or focused. */
	.copy {
		display: inline-grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--muted);
		cursor: pointer;
	}

	.copy:hover,
	.copy:focus-visible {
		color: var(--text);
		border-color: var(--accent);
	}

	/* Kept in the page while empty, so screen readers announce the result. */
	.copied {
		color: var(--muted);
	}

	.current-email {
		overflow-wrap: anywhere;
	}

	/* The chip keeps its own height when the label beside it wraps to two lines (S23). */
	.lines li.consent {
		align-items: center;
	}

	.person-rule {
		display: flex;
		gap: 0.4rem;
		align-items: flex-start;
		margin: 0 0 0.75rem;
	}

	.person-rule svg {
		flex: none;
		margin-top: 0.15em;
	}

	/* The coupons label is a line of its own and the numbers start below it, whatever the card width (S16). */
	.coupons {
		display: grid;
		gap: 0.2rem;
	}

	.coupons p {
		margin: 0;
	}

	.coupons-numbers {
		overflow-wrap: anywhere;
	}

	.stack {
		display: grid;
		gap: 0.75rem;
	}

	.edit-name {
		margin-top: 1rem;
	}

	.checkout-context summary {
		cursor: pointer;
		font-weight: 600;
	}

	.checkout-context dl {
		margin-top: 0.75rem;
	}

	.context-panel {
		grid-column: 1 / -1;
	}

	/* As many columns as fit, one on a narrow phone (S5). */
	.context-fields {
		grid-template-columns: repeat(auto-fill, minmax(min(12rem, 100%), 1fr));
		gap: 0.9rem 1.25rem;
	}

	.context-fields .wide {
		grid-column: 1 / -1;
	}

	.attribution {
		display: block;
	}

	.user-agent {
		overflow-wrap: anywhere;
		font-size: var(--step--1);
	}

	.edit-name summary {
		cursor: pointer;
		font-weight: 600;
	}

	.edit-name > :not(summary) {
		margin-top: 0.75rem;
	}

	.name-fields {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(10rem, 100%), 1fr));
		gap: 0.75rem;
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	/* The person's purchases take the whole row: one line per receipt, unfolded on demand (S13). */
	.person {
		grid-column: 1 / -1;
	}

	.chances,
	.items {
		margin: 0 0 0.5rem;
		padding-left: 1.1rem;
	}

	.chances li + li {
		margin-top: 0.4rem;
	}

	.other {
		border-top: 1px solid var(--border);
		padding: 0.6rem 0;
	}

	.other summary {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1rem;
		cursor: pointer;
	}

	.other summary .money {
		margin-left: auto;
	}

	.other > :not(summary) {
		margin-top: 0.5rem;
	}
</style>
