<script lang="ts">
	import { untrack } from 'svelte';
	import { refreshAll } from '$app/navigation';
	import CampaignBalance from '#lib/components/admin/CampaignBalance.svelte';
	import CampaignExpenses from '#lib/components/admin/CampaignExpenses.svelte';
	import { pendingFeesNote } from '#lib/finance.js';
	import { calendarDay, campaignStatusLabel, dateTime, money, orderActivityLabel, orderStatusLabel } from '#lib/format.js';
	import { connectLive, type LiveStatus } from '#lib/live.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const overview = $derived(data.overview);
	// General or one campaign, from ?campana= (odd/tasks/campaign-finance.md S1): the live refresh
	// re-reads the same URL, so it keeps the scope.
	const scoped = $derived(overview.scope.campaign);
	const canEditExpenses = $derived(data.session.permissions.includes('finance.expenses'));
	// A refusal comes back with the form; a save comes back as a fresh page with its notice (?hecho=).
	const expenseFeedback = $derived(form?.target === 'expense' ? form : data.notice ? { ok: true, message: data.notice } : null);
	const currency = $derived(data.session.organization.currency);
	const timezone = $derived(data.session.organization.timezone);
	const k = $derived(overview.kpis);
	const peak = $derived(Math.max(1, ...overview.daily.map((day) => day.totalMinor)));
	/** The chart's geometry (viewBox units): a 50-wide slot per day, bars up to 170 tall on a baseline at 190. */
	const barHeight = (totalMinor: number) => Math.max(2, (totalMinor / peak) * 170);
	const salesCount = (orders: number) => `${orders} ${orders === 1 ? 'venta' : 'ventas'}`;
	/** The bar pointed at or focused, whose day, sales and amount the tooltip shows (odd/tasks/buyer-identity-dni.md S4). */
	let activeDay = $state<number | null>(null);
	const tip = $derived.by(() => {
		const day = activeDay === null ? undefined : overview.daily[activeDay];
		if (!day || activeDay === null) return null;
		const width = 200;
		const height = 56;
		const x = Math.min(700 - width, Math.max(0, activeDay * 50 + 25 - width / 2));
		const y = Math.max(0, 190 - barHeight(day.totalMinor) - height - 8);
		return { x, y, width, height, date: calendarDay(day.day), detail: `${salesCount(day.orders)} · ${money(day.totalMinor, currency)}` };
	});

	// The dashboard is a snapshot. Change notices from the live stream make it re-read
	// the whole snapshot, and so does coming back to the tab, so a dropped connection
	// never leaves stale numbers (FR-OPS-02, AC-04).
	let refreshing = $state(false);
	let live = $state<LiveStatus>('connecting');
	$effect(() => {
		const refresh = async () => {
			if (document.visibilityState !== 'visible') return;
			refreshing = true;
			await refreshAll();
			refreshing = false;
		};
		// Resume after the snapshot this page rendered; later snapshots do not reconnect.
		const after = untrack(() => data.overview.lastEventId);
		const disconnect = connectLive({
			url: `/admin/eventos?after=${after}`,
			refresh,
			onStatus: (status) => (live = status),
			isVisible: () => document.visibilityState === 'visible'
		});
		document.addEventListener('visibilitychange', refresh);
		return () => {
			disconnect();
			document.removeEventListener('visibilitychange', refresh);
		};
	});
	const liveLabel: Record<LiveStatus, string> = {
		connecting: 'Conectando…',
		live: 'En vivo',
		reconnecting: 'Reconectando…',
		polling: 'Sin conexión en vivo: se actualiza cada 30 segundos'
	};

	// Three a row: the sales and what was taken back, what they leave and the other costs, then the
	// projected net with the activity.
	const cards = $derived([
		{ label: 'Ventas aprobadas', value: money(k.grossApprovedMinor, currency), note: `${k.paidOrders} órdenes pagadas` },
		{ label: 'Reintegros', value: money(k.refundedMinor, currency), note: 'Reintegros y contracargos' },
		{
			label: 'Comisiones de Mercado Pago',
			value: money(k.feesMinor, currency),
			note: pendingFeesNote(k.feesPendingPayments) ?? 'Informadas por Mercado Pago'
		},
		{
			label: 'Ventas netas',
			value: money(k.netSalesMinor, currency),
			note: 'Ventas − reintegros − comisiones',
			negative: k.netSalesMinor < 0
		},
		{ label: 'Premios comprometidos', value: money(k.prizesCommittedMinor, currency), note: `${money(k.prizesDeliveredMinor, currency)} entregados` },
		{ label: 'Gastos', value: money(k.expensesMinor, currency), note: scoped ? 'Cargados a esta campaña' : 'De todas las campañas' },
		// S5: the same formula as the campaign balance (ADR 0025).
		{
			label: 'Neto proyectado',
			value: money(k.projectedNetMinor, currency),
			note: 'Ventas − reintegros − comisiones − premios − gastos',
			negative: k.projectedNetMinor < 0
		},
		{ label: 'Pagos pendientes', value: String(k.pendingOrders), note: 'Órdenes esperando a Mercado Pago' },
		{ label: 'Participantes', value: String(k.participants), note: `${k.entries} participaciones vigentes` }
	]);
	const scopeStatus = $derived(scoped ? (campaignStatusLabel[scoped.status] ?? { label: scoped.status, tone: 'neutral' }) : null);
</script>

<svelte:head>
	<title>Resumen | Panel</title>
</svelte:head>

<header class="head">
	<div class="title">
		<h1>Resumen</h1>
		<p class="scope-name" data-testid="overview-scope">
			{#if scoped}
				<span>Campaña: <strong>{scoped.title}</strong></span>
				{#if scopeStatus}<span class="chip {scopeStatus.tone}">{scopeStatus.label}</span>{/if}
			{:else}
				<span>General: toda la organización</span>
			{/if}
		</p>
	</div>
	<p class="muted small status" aria-live="polite">
		<span class="indicator {live}" data-testid="live-status">{liveLabel[live]}</span>
		<span>{refreshing ? 'Actualizando…' : `Actualizado ${dateTime(overview.generatedAt, timezone)}`}</span>
	</p>
</header>

<!-- S1: a GET form, so the scope is a link: reload and back keep it, and it works without JavaScript. -->
<form class="scope" method="GET" action="/admin">
	<div class="field">
		<label for="scope">Ver el resumen de</label>
		<select id="scope" name="campana">
			<option value="" selected={!scoped}>General</option>
			{#each overview.campaigns as option (option.id)}
				<option value={option.id} selected={scoped?.id === option.id}>{option.title}</option>
			{/each}
		</select>
	</div>
	<!-- Full height, so it lines up with the selector box. -->
	<button class="button secondary">Ver</button>
</form>

{#if data.scopeError}<p class="notice error" role="alert">{data.scopeError}</p>{/if}

{#if overview.alerts.length}
	<div class="alerts">
		{#each overview.alerts as alert (`${alert.kind}:${alert.message}`)}
			<!-- The coupons running low (S4), one per open campaign, say what remains in the message and carry no count (null). -->
			<p class="notice error">{#if alert.count !== null}<strong>{alert.count}</strong>{' '}{/if}{alert.message}</p>
		{/each}
	</div>
{/if}

<section class="cards" aria-label="Indicadores">
	{#each cards as card (card.label)}
		<article class="panel card">
			<p class="muted small">{card.label}</p>
			<p class="value" class:negative={card.negative}>{card.value}</p>
			<p class="muted small">{card.note}</p>
		</article>
	{/each}
</section>

{#if scoped && overview.balance && data.expenses}
	<div class="finance">
		<CampaignBalance balance={overview.balance} {currency} />
		<CampaignExpenses
			campaignId={scoped.id}
			expenses={data.expenses.expenses}
			totalMinor={data.expenses.totalMinor}
			{currency}
			canEdit={canEditExpenses}
			editing={data.editing}
			removing={data.removing}
			today={data.today}
			feedback={expenseFeedback}
		/>
	</div>
{/if}

<div class="grid">
	<section class="panel" aria-labelledby="chart-title">
		<h2 id="chart-title">Ventas de los últimos 14 días</h2>
		<svg class="chart" viewBox="0 0 700 220" role="group" aria-label="Ventas diarias de los últimos 14 días">
			{#each overview.daily as day, index (day.day)}
				{@const height = barHeight(day.totalMinor)}
				<!-- The whole day's slot answers the pointer, so a short bar is as easy to hit as a tall one. Each
				     bar is a data point the keyboard can step through, so it takes focus without being a control. -->
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<g
					class="bar"
					class:active={activeDay === index}
					tabindex="0"
					role="img"
					aria-label="{calendarDay(day.day)}: {salesCount(day.orders)}, {money(day.totalMinor, currency)}"
					onpointerenter={() => (activeDay = index)}
					onpointerleave={() => (activeDay = null)}
					onfocus={() => (activeDay = index)}
					onblur={() => (activeDay = null)}
				>
					<rect class="hit" x={index * 50} y="0" width="50" height="220" />
					<rect class="fill" x={index * 50 + 8} y={190 - height} width="34" height={height} rx="4" class:today={index === overview.daily.length - 1} />
					<text x={index * 50 + 25} y="212" text-anchor="middle">{day.day.slice(8)}</text>
				</g>
			{/each}
			{#if tip}
				<g class="tip" aria-hidden="true">
					<rect x={tip.x} y={tip.y} width={tip.width} height={tip.height} rx="6" />
					<text class="date" x={tip.x + tip.width / 2} y={tip.y + 22} text-anchor="middle">{tip.date}</text>
					<text class="detail" x={tip.x + tip.width / 2} y={tip.y + 44} text-anchor="middle">{tip.detail}</text>
				</g>
			{/if}
		</svg>
	</section>

	<section class="panel" aria-labelledby="recent-title">
		<h2 id="recent-title">Actividad reciente</h2>
		{#if overview.recent.length === 0}
			<p class="muted">Todavía no hay órdenes.</p>
		{:else}
			<ul class="recent">
				{#each overview.recent as order (order.id)}
					{@const status = orderStatusLabel[order.status] ?? { label: order.status, tone: 'neutral' }}
					<li>
						<div>
							<!-- What the time is, by status, and the order itself (odd/tasks/order-buyer-data.md S5, L4). -->
							<p class="ref"><a href="/admin/pedidos/{order.id}">{order.reference}</a></p>
							<p class="muted small">{order.buyer} · {orderActivityLabel[order.status] ?? status.label} {dateTime(order.at, timezone)}</p>
						</div>
						<span class="chip {status.tone}">{status.label}</span>
						<span class="money">{money(order.totalMinor, currency)}</span>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

<style>
	.status {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1rem;
		align-items: center;
	}

	.indicator {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		font-weight: 600;
	}

	.indicator::before {
		content: '';
		width: 0.55rem;
		height: 0.55rem;
		border-radius: 50%;
		background: var(--muted);
	}

	.indicator.live::before {
		background: var(--success);
	}

	.indicator.reconnecting::before,
	.indicator.polling::before {
		background: var(--warning);
	}

	.head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 0.5rem 1rem;
		margin-bottom: 1.5rem;
	}

	h1 {
		font-size: var(--step-4);
		text-transform: uppercase;
	}

	h2 {
		font-size: var(--step-1);
		text-transform: uppercase;
		margin-bottom: 1rem;
	}

	.small {
		font-size: var(--step--1);
	}

	.alerts {
		display: grid;
		gap: 0.5rem;
		margin-bottom: 1.25rem;
	}

	.title {
		display: grid;
		gap: 0.35rem;
	}

	.scope-name {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 0.75rem;
		align-items: center;
	}

	.scope {
		display: flex;
		flex-wrap: wrap;
		gap: 0.6rem;
		align-items: end;
		margin-bottom: 1.25rem;
	}

	.scope .field {
		flex: 0 1 26rem;
		min-width: 0;
	}

	.cards {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 1rem;
		margin-bottom: 1rem;
	}

	.value.negative {
		color: var(--danger);
	}

	.finance {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
		gap: 1rem;
		align-items: start;
		margin-bottom: 1rem;
	}

	.card {
		display: grid;
		gap: 0.35rem;
	}

	/* Three cards a row: a large amount, sign included, stays on one line. */
	.value {
		font: 800 var(--step-2) / 1.05 var(--font-display);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}

	.grid {
		display: grid;
		grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
		gap: 1rem;
	}

	.chart {
		width: 100%;
		height: auto;
	}

	.chart rect.fill {
		fill: color-mix(in srgb, var(--accent) 45%, var(--surface-2));
	}

	.chart rect.fill.today {
		fill: var(--accent);
	}

	.chart rect.hit {
		fill: transparent;
	}

	.chart .bar {
		cursor: default;
		outline: none;
	}

	.chart .bar.active rect.hit {
		fill: color-mix(in srgb, var(--text) 6%, transparent);
	}

	.chart .bar:focus-visible rect.hit {
		stroke: var(--accent);
		stroke-width: 2;
	}

	.chart text {
		fill: var(--muted);
		font-size: 12px;
	}

	.chart .tip {
		pointer-events: none;
	}

	.chart .tip rect {
		fill: var(--surface);
		stroke: var(--border);
	}

	.chart .tip text {
		fill: var(--text);
		font-size: 16px;
	}

	.chart .tip text.date {
		fill: var(--muted);
		font-size: 14px;
	}

	.chart .tip text.detail {
		font-weight: 600;
	}

	.recent {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	.recent li {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto;
		gap: 0.75rem;
		align-items: center;
		padding-block: 0.7rem;
		border-bottom: 1px solid var(--border);
	}

	.ref {
		font-weight: 700;
	}

	@media (max-width: 1100px) {
		.grid,
		.finance {
			grid-template-columns: 1fr;
		}

		.cards {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	@media (max-width: 760px) {
		.cards {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
