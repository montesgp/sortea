<script lang="ts">
	import { orderOriginLabels } from '@sortea/domain';
	import { afterNavigate, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import DateField from '#lib/components/DateField.svelte';
	import SuccessNotice from '#lib/components/SuccessNotice.svelte';
	import { dateFieldValue } from '#lib/date-input.js';
	import { dateTime, money, orderStatusLabel } from '#lib/format.js';
	import { orderHref, withoutNotice } from './list-return.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	// A refused filter (a reversed date range) shows its message over an empty list.
	const result = $derived(data.result ?? { orders: [], page: 1, pageSize: 25, total: 0 });
	const timezone = $derived(data.session.organization.timezone);
	// Name, email and document only match for staff who can see personal data (orders.pii, ADR 0010;
	// odd/tasks/direct-raffle-checkout.md S12).
	const buyerSearch = $derived(data.session.permissions.includes('orders.pii'));
	const pages = $derived(Math.max(1, Math.ceil(result.total / result.pageSize)));
	// The owner deletes an expired order from its row (owner-feedback-2026-11-27 S1); the API checks orders.manage again.
	const canDelete = $derived(data.session.permissions.includes('orders.manage'));
	const deleteForm = $derived(form && 'action' in form && form.action === 'deleteOrder' ? form : null);
	const deleteError = $derived(deleteForm && 'message' in deleteForm ? deleteForm.message : null);
	// With JavaScript the first tap asks in place; without it the first post comes back asking.
	let picked = $state<string | null | undefined>(undefined);
	const confirmingId = $derived(picked !== undefined ? picked : deleteForm && 'confirm' in deleteForm ? deleteForm.id : null);
	// The list's own filters, so posting and cancelling come back to the same list.
	const listQuery = $derived.by(() => {
		const params = new URLSearchParams();
		for (const key of ['status', 'q', 'from', 'to', 'page'] as const) if (data.filters[key]) params.set(key, data.filters[key]);
		return String(params);
	});
	const pageLink = (number: number) => {
		const params = new URLSearchParams();
		for (const key of ['status', 'q', 'from', 'to'] as const) if (data.filters[key]) params.set(key, data.filters[key]);
		params.set('page', String(number));
		return `?${params}`;
	};
	// The deletion notice shows once (odd/tasks/cleanup-2026-11-28.md S2): the address drops `eliminado` without
	// navigating, so the notice stays on screen and coming back to this list from an order does not show it again.
	// After the navigation, not on mount: on a full page load the router has not started at mount yet.
	afterNavigate(() => {
		const clean = withoutNotice(new URL(page.url.href));
		if (clean) replaceState(clean, page.state);
	});
</script>

<svelte:head>
	<title>Pedidos | Panel</title>
</svelte:head>

<h1>Pedidos</h1>

<form class="filters" method="GET">
	<div class="field search">
		<!-- Every admin finds an order by its Mercado Pago operation number (odd/tasks/order-buyer-data.md S2). -->
		<label for="q">{buyerSearch ? 'Comprobante, N.º de operación, nombre, email o DNI/CUIT/CUIL' : 'Comprobante o N.º de operación'}</label>
		<input id="q" name="q" maxlength="40" defaultValue={data.filters.q} placeholder={buyerSearch ? 'Comprobante, Ana Pérez, ana@… o 30.123.456' : 'Comprobante o N.º de operación'} />
	</div>
	<div class="field">
		<label for="status">Estado</label>
		<select id="status" name="status">
			<option value="todos" selected={data.filters.status === 'todos'}>Todos</option>
			{#each Object.entries(orderStatusLabel) as [value, info] (value)}
				<option {value} selected={data.filters.status === value}>{info.label}</option>
			{/each}
		</select>
	</div>
	<!-- Whole days in the organization's time zone; the API checks the range. -->
	<div class="field">
		<label for="from">Desde</label>
		<DateField id="from" name="from" kind="date" date={dateFieldValue(data.filters.from)} />
	</div>
	<div class="field">
		<label for="to">Hasta</label>
		<DateField id="to" name="to" kind="date" date={dateFieldValue(data.filters.to)} />
	</div>
	<button class="button secondary">Filtrar</button>
	<!-- Back to the default: paid orders (owner-feedback-2026-11-17 S1), forgetting the remembered filters (owner-feedback-2026-11-29 S2). -->
	{#if data.filters.q || data.filters.status !== 'paid' || data.filters.from || data.filters.to}<a class="button quiet" href="/admin/pedidos?limpiar=1">Limpiar</a>{/if}
</form>

{#if data.deleted}<SuccessNotice class="list-notice">Pedido {data.deleted} eliminado.</SuccessNotice>{/if}
{#if data.error}<p class="notice error" role="alert">{data.error}</p>{/if}
{#if deleteError}<p class="notice error" role="alert">{deleteError}</p>{/if}

<p class="muted small">{result.total} pedidos. Los datos de contacto se muestran enmascarados.</p>

<div class="table-wrap">
	<table>
		<thead>
			<tr>
				<th scope="col">Comprobante</th>
				<th scope="col">Comprador</th>
				<th scope="col">Origen</th>
				<th scope="col">Estado</th>
				<th scope="col">Entrega</th>
				<th scope="col" class="num">Total</th>
				<th scope="col">Creado</th>
				{#if canDelete}<th scope="col">Acciones</th>{/if}
			</tr>
		</thead>
		<tbody>
			{#each result.orders as order (order.id)}
				{@const status = orderStatusLabel[order.status] ?? { label: order.status, tone: 'neutral' }}
				<tr>
					<!-- The link carries this list, so "Volver a pedidos" comes back to it (hotfix-2026-11-28 S2). -->
					<td><a href={orderHref(order.id, data.listQuery ?? '')}>{order.reference}</a></td>
					<!-- A direct-link order may have no email (S6): no dangling separator, and "Sin email" once paid. -->
					<td>{order.buyer}<br /><span class="muted small">{[order.email || (order.buyerEmailMissing ? 'Sin email' : ''), order.province].filter(Boolean).join(' · ')}</span></td>
					<td>{orderOriginLabels[order.origin ?? 'cart']}</td>
					<td><span class="chip {status.tone}">{status.label}</span></td>
					<td>{{ digital: 'Digital', pickup: 'Retiro', shipping: 'Envío' }[order.deliveryMethod]}</td>
					<td class="num money">{money(order.totalMinor, order.currency)}</td>
					<td class="small">{dateTime(order.createdAt, timezone)}</td>
					{#if canDelete}
						<td class="row-action">
							{#if order.deletable && confirmingId === order.id}
								<form method="POST" action="?{listQuery}&/deleteOrder" class="confirm">
									<input type="hidden" name="id" value={order.id} />
									<input type="hidden" name="confirm" value="yes" />
									<p>¿Eliminar {order.reference}? No se puede deshacer.</p>
									<div class="row-buttons">
										<button class="button small danger">Sí, eliminar</button>
										<a
											class="button small secondary"
											href="?{listQuery}"
											onclick={(event) => {
												event.preventDefault();
												picked = null;
											}}>Cancelar</a
										>
									</div>
								</form>
							{:else if order.deletable}
								<form method="POST" action="?{listQuery}&/deleteOrder">
									<input type="hidden" name="id" value={order.id} />
									<button
										class="button small danger"
										onclick={(event) => {
											event.preventDefault();
											picked = order.id;
										}}>Eliminar</button
									>
								</form>
							{:else if order.deletionReason}
								<!-- An expired order that is evidence stays; the reason is there on hover, quietly. -->
								<span class="muted small" title={order.deletionReason}>—</span>
							{/if}
						</td>
					{/if}
				</tr>
			{:else}
				<tr><td colspan={canDelete ? 8 : 7} class="muted">No hay pedidos con esos filtros.</td></tr>
			{/each}
		</tbody>
	</table>
</div>

{#if pages > 1}
	<nav class="pager" aria-label="Páginas">
		{#if result.page > 1}<a class="button secondary small" href={pageLink(result.page - 1)}>Anterior</a>{/if}
		<span class="muted small">Página {result.page} de {pages}</span>
		{#if result.page < pages}<a class="button secondary small" href={pageLink(result.page + 1)}>Siguiente</a>{/if}
	</nav>
{/if}

<style>
	h1 {
		font-size: var(--step-4);
		text-transform: uppercase;
		margin-bottom: 1.5rem;
	}

	.filters {
		display: flex;
		flex-wrap: wrap;
		gap: 1rem;
		align-items: end;
		margin-bottom: 1rem;
	}

	/* Wide enough for the whole placeholder; it takes the full row on narrow screens. */
	.search {
		flex: 1 1 24rem;
		max-width: 32rem;
	}

	.small {
		font-size: var(--step--1);
	}

	/* Room between the deletion notice and the count below it (owner-feedback-2026-11-29 S3). */
	:global(.list-notice) {
		margin-bottom: 1rem;
	}

	.table-wrap {
		overflow-x: auto;
		margin-top: 1rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}

	table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--step--1);
	}

	th,
	td {
		padding: 0.8rem 1rem;
		text-align: left;
		border-bottom: 1px solid var(--border);
		vertical-align: middle;
	}

	th {
		background: var(--surface);
		font-weight: 700;
		white-space: nowrap;
	}

	.num {
		text-align: right;
	}

	.button.danger {
		--button-bg: var(--danger);
		--button-fg: #fff;
	}

	/* The confirmation wraps inside its cell; the table still scrolls sideways on narrow screens. */
	.row-action {
		min-width: 9rem;
	}

	.confirm p {
		margin: 0 0 0.5rem;
	}

	.row-buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}

	.pager {
		display: flex;
		gap: 1rem;
		align-items: center;
		margin-top: 1rem;
	}
</style>
