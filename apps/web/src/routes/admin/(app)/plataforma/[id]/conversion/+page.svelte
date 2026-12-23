<script lang="ts">
	import DateField from '#lib/components/DateField.svelte';
	import { ALL_CAMPAIGNS, conversionBarWidth, conversionHref, durationLabel, percentLabel } from '#lib/conversion.js';
	import { dateFieldValue } from '#lib/date-input.js';
	import { calendarDay, campaignStatusLabel } from '#lib/format.js';
	import { conversionQuickRanges, localDay, type ConversionCampaign, type ConversionDimension } from '@sortea/domain';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const report = $derived(data.result);
	// The form shows what was typed, else the range the API answered (the last 30 days by default).
	const from = $derived(data.filters.from || (report ? dateFieldValue(report.range.from) : ''));
	const to = $derived(data.filters.to || (report ? dateFieldValue(report.range.to) : ''));
	const typed = $derived(Boolean(data.filters.from || data.filters.to));
	const scope = $derived(report ? `${report.organization.name}${report.campaign ? `, campaña «${report.campaign.title}»` : ''}: ` : '');
	// S6: the chosen campaign's dates and status, as days of the organization; the options show only names (showcase-video L5).
	function campaignSummary(campaign: ConversionCampaign, timezone: string): string {
		const day = (instant: string) => calendarDay(localDay(instant, timezone));
		const dates = campaign.opensAt ? (campaign.closesAt ? `Del ${day(campaign.opensAt)} al ${day(campaign.closesAt)}` : `Desde el ${day(campaign.opensAt)}`) : 'Fechas a definir';
		return `${dates} · ${campaignStatusLabel[campaign.status]?.label ?? campaign.status}`;
	}
	// Links, so they work without JavaScript and can be shared; the one shown is marked.
	const quickRanges = $derived(
		report
			? [
					...(report.campaign ? [{ label: 'Toda la campaña', href: conversionHref(data.organizationId, report.campaign.id), current: !typed }] : []),
					...conversionQuickRanges(report.today).map((range) => ({
						label: range.label,
						href: conversionHref(data.organizationId, data.campaign, { from: dateFieldValue(range.from), to: dateFieldValue(range.to) }),
						current: (typed || !report.campaign) && report.range.from === range.from && report.range.to === range.to
					}))
				]
			: []
	);
	const breakdowns: { dimension: ConversionDimension; caption: string; heading: string }[] = [
		{ dimension: 'origin', caption: 'Por origen', heading: 'Origen' },
		{ dimension: 'client', caption: 'Por app o navegador', heading: 'App o navegador' },
		{ dimension: 'device', caption: 'Por dispositivo', heading: 'Dispositivo' },
		{ dimension: 'province', caption: 'Por provincia', heading: 'Provincia' },
		{ dimension: 'hour', caption: 'Por hora del día', heading: 'Hora' },
		{ dimension: 'page', caption: 'Por página', heading: 'Página' }
	];
	const cards = $derived(
		report
			? [
					{ label: 'Pedidos', value: String(report.totals.created), note: `${report.totals.failed} sin pagar tras intentarlo, ${report.totals.pending} esperando el pago` },
					{ label: 'Volvieron de Mercado Pago', value: String(report.totals.returned), note: 'Llegaron a la página del resultado' },
					{ label: 'Pagados', value: String(report.totals.paid), note: 'Incluye los devueltos después' },
					{ label: 'Abandonados', value: String(report.totals.abandoned), note: 'Vencidos sin ningún pago en Mercado Pago' },
					{ label: 'Conversión', value: percentLabel(report.totals.conversion), note: 'Pagados sobre pedidos' },
					{
						label: 'Tiempo hasta pagar',
						value: durationLabel(report.timeToPay.medianSeconds),
						note: `mediana · ${durationLabel(report.timeToPay.p90Seconds)} p90`
					}
				]
			: []
	);
</script>

<svelte:head>
	<title>Conversión | Plataforma</title>
</svelte:head>

<a class="small" href="/admin/plataforma/{data.organizationId}">Volver a {report?.organization.name ?? 'la organización'}</a>
<h1>Conversión</h1>
<p class="muted small">
	{scope}los pedidos {report?.campaign ? 'de la campaña ' : ''}creados en el período, por días de {report?.organization.timezone ?? 'la organización'}. Las visitas no se cuentan
	(ADR 0019): el reporte empieza cuando se crea el pedido. Los pedidos anteriores al registro del contexto de la compra figuran como «Sin datos».
</p>

<form class="filters" method="GET">
	<!-- The campaign shown: choosing another one drops these dates so it fills its own (S6). -->
	<input type="hidden" name="previous" value={data.campaign} />
	<!-- One row aligned at the bottom of the fields, the hint under the whole row (owner-feedback-2026-11-29 S1). -->
	<div class="filter-row">
		<div class="field campaign">
			<label for="campaign">Campaña</label>
			<select id="campaign" name="campaign" aria-describedby="campaign-hint">
				<option value={ALL_CAMPAIGNS} selected={data.campaign === ALL_CAMPAIGNS}>Todas las campañas</option>
				{#each report?.campaigns ?? [] as campaign (campaign.id)}
					<option value={campaign.id} selected={data.campaign === campaign.id}>{campaign.title}</option>
				{/each}
			</select>
		</div>
		<div class="field">
			<label for="from">Desde</label>
			<DateField id="from" name="from" kind="date" date={from} />
		</div>
		<div class="field">
			<label for="to">Hasta</label>
			<DateField id="to" name="to" kind="date" date={to} />
		</div>
		<button class="button secondary">Ver</button>
	</div>
	<p class="hint" id="campaign-hint">
		{#if report?.campaign}{campaignSummary(report.campaign, report.organization.timezone)}. Sin fechas, cuenta desde la apertura hasta el cierre (o hasta hoy).{:else}Con una campaña se cuentan solo sus pedidos y, sin fechas, desde su apertura hasta su cierre (o hasta hoy).{/if}
	</p>
</form>

{#if quickRanges.length}
	<nav class="quick" aria-label="Rangos rápidos">
		{#each quickRanges as range (range.label)}
			<a class="button small {range.current ? '' : 'secondary'}" href={range.href} aria-current={range.current ? 'true' : undefined}>{range.label}</a>
		{/each}
	</nav>
{/if}

{#if data.error}<p class="notice error" role="alert">{data.error}</p>{/if}

{#if report}
	<section class="cards" aria-label="Resumen">
		{#each cards as card (card.label)}
			<article class="panel card">
				<p class="muted small">{card.label}</p>
				<p class="value">{card.value}</p>
				<p class="muted small">{card.note}</p>
			</article>
		{/each}
	</section>

	{#if report.totals.created === 0}
		<p class="panel muted">No hay pedidos creados entre el {calendarDay(report.range.from)} y el {calendarDay(report.range.to)}.</p>
	{:else}
		{#each breakdowns as breakdown (breakdown.dimension)}
			<div class="table-wrap">
				<table>
					<caption>{breakdown.caption}</caption>
					<thead>
						<tr>
							<th scope="col">{breakdown.heading}</th>
							<th scope="col">Pedidos</th>
							<th scope="col">Volvieron de Mercado Pago</th>
							<th scope="col">Pagados</th>
							<th scope="col">Abandonados</th>
							<th scope="col">Conversión</th>
						</tr>
					</thead>
					<tbody>
						{#each report.breakdowns[breakdown.dimension] as row (row.key)}
							<tr class:empty={row.created === 0}>
								<th scope="row">{row.label}</th>
								<td>{row.created}</td>
								<td>{row.returned}</td>
								<td>{row.paid}</td>
								<td>{row.abandoned}</td>
								<td class="conversion">
									<span class="track" aria-hidden="true"><span class="bar" style:width={conversionBarWidth(row.conversion)}></span></span>
									{percentLabel(row.conversion)}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			{#if breakdown.dimension === 'province'}
				<!-- DB-IP Lite is CC BY 4.0: the attribution goes next to the location it gives. -->
				<p class="muted small">Ubicación aproximada por <a href="https://db-ip.com" rel="noopener noreferrer" target="_blank">IP Geolocation by DB-IP</a>.</p>
			{/if}
		{/each}
	{/if}
{/if}

<style>
	h1 {
		font-size: var(--step-4);
		text-transform: uppercase;
		margin: 0.5rem 0;
	}

	.small {
		font-size: var(--step--1);
	}

	.filters {
		display: grid;
		gap: 0.5rem;
		margin: 1rem 0;
	}

	/* The campaign takes the room left; on a phone each field takes its own line. */
	.filter-row {
		display: flex;
		flex-wrap: wrap;
		gap: 1rem;
		align-items: end;
	}

	.campaign {
		flex: 1 1 22rem;
		max-width: 40rem;
		min-width: 0;
	}

	.campaign select {
		width: 100%;
	}

	/* Under the whole row, like a field's hint. */
	.filters .hint {
		font-size: var(--step--1);
		color: var(--muted);
	}

	@media (max-width: 599px) {
		.filter-row > .field {
			flex: 1 1 100%;
			max-width: none;
		}
	}

	.quick {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin: -0.25rem 0 1rem;
	}

	.cards {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 1rem;
		margin-bottom: 1rem;
	}

	.card {
		display: grid;
		gap: 0.35rem;
	}

	.value {
		font: 800 var(--step-2) / 1.05 var(--font-display);
		font-variant-numeric: tabular-nums;
	}

	.table-wrap {
		overflow-x: auto;
		margin-top: 1.5rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
	}

	table {
		width: 100%;
		border-collapse: collapse;
		font-size: var(--step--1);
		font-variant-numeric: tabular-nums;
	}

	caption {
		text-align: left;
		font-weight: 700;
		padding: 0.7rem 1rem;
	}

	th,
	td {
		padding: 0.6rem 1rem;
		text-align: left;
		border-top: 1px solid var(--border);
	}

	thead th {
		background: var(--surface);
	}

	tbody th {
		font-weight: 600;
	}

	tr.empty {
		color: var(--muted);
	}

	.conversion {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		min-width: 10rem;
		white-space: nowrap;
	}

	.track {
		flex: 0 0 6rem;
		height: 0.5rem;
		border-radius: 999px;
		background: var(--surface);
		border: 1px solid var(--border);
		overflow: hidden;
	}

	.bar {
		display: block;
		height: 100%;
		background: var(--accent);
	}

	@media (max-width: 760px) {
		.cards {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
