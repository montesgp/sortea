import { sql, type Executor } from '@sortea/db';
import {
	conversionDimensions,
	conversionKeyLabel,
	conversionPercent,
	NO_DATA_KEY,
	zonedDayRange,
	type ConversionDimension,
	type ConversionReport,
	type ConversionRow
} from '@sortea/domain';

/** A type, not an interface: `execute` wants a record. */
type GroupRow = {
	dimension: ConversionDimension | 'total';
	key: string | null;
	created: number;
	returned: number;
	paid: number;
	abandoned: number;
	failed: number;
	pending: number;
	without_context: number;
	median_seconds: number | null;
	p90_seconds: number | null;
	paid_timed: number;
};

/**
 * The conversion report of one organization (odd/tasks/checkout-insights.md S3, ADR 0028), read inside
 * its tenant, so the policy keeps every other organization's orders out. One pass over the orders created
 * between two local days, both inclusive: each order is counted once per breakdown, under the key its
 * purchase context gives, or `none` when it has no context (orders placed before it existed) or the
 * context does not tell. With `campaignId`, only that campaign's orders (S6). Only counts and times leave
 * the query: never an address, a city or a user agent.
 */
export async function conversionReport(
	tx: Executor,
	organization: { id: string; name: string; timezone: string },
	range: { from: string; to: string },
	campaignId?: string
): Promise<ConversionReport> {
	const { start, end } = zonedDayRange(range.from, range.to, organization.timezone);
	const rows = await tx.execute<GroupRow>(sql`
		with facts as (
			select
				o.origin::text as origin,
				c.order_id is null as without_context,
				case when c.in_app is not null then 'app:' || c.in_app when c.browser is not null then 'browser:' || c.browser end as client,
				c.device,
				case when c.region is not null then coalesce(c.country, '') || '|' || c.region end as province,
				extract(hour from o.created_at at time zone ${organization.timezone})::int::text as hour,
				c.page,
				c.returned_at is not null as returned,
				o.status in ('paid', 'refunded', 'charged_back') as paid,
				o.status in ('expired', 'payment_failed') and not exists (select 1 from app.payments p where p.order_id = o.id) as abandoned,
				o.status in ('expired', 'payment_failed') and exists (select 1 from app.payments p where p.order_id = o.id) as failed,
				o.status = 'pending_payment' as pending,
				case when o.status in ('paid', 'refunded', 'charged_back') then
					greatest(0, extract(epoch from coalesce(
						(select min(p.approved_at) from app.payments p where p.order_id = o.id and p.approved_at is not null),
						o.paid_at
					) - o.created_at))
				end as seconds_to_pay
			from app.orders o
			left join app.order_checkout_contexts c on c.order_id = o.id
			where o.created_at >= ${start!.toISOString()}::timestamptz and o.created_at < ${end!.toISOString()}::timestamptz
				${campaignId ? sql`and o.campaign_id = ${campaignId}::uuid` : sql``}
		)
		select
			d.dimension,
			d.key,
			count(*)::int as created,
			(count(*) filter (where returned))::int as returned,
			(count(*) filter (where paid))::int as paid,
			(count(*) filter (where abandoned))::int as abandoned,
			(count(*) filter (where failed))::int as failed,
			(count(*) filter (where pending))::int as pending,
			(count(*) filter (where without_context))::int as without_context,
			round(percentile_cont(0.5) within group (order by seconds_to_pay))::int as median_seconds,
			round(percentile_cont(0.9) within group (order by seconds_to_pay))::int as p90_seconds,
			count(seconds_to_pay)::int as paid_timed
		from facts
		cross join lateral (values
			('total', ''),
			('origin', origin),
			('client', client),
			('device', device),
			('province', province),
			('hour', hour),
			('page', page)
		) as d(dimension, key)
		group by d.dimension, d.key
	`);

	const total = rows.find((row) => row.dimension === 'total');
	const breakdowns = Object.fromEntries(
		conversionDimensions.map((dimension) => {
			const found = rows.filter((row) => row.dimension === dimension).map((row) => breakdownRow(dimension, row.key ?? NO_DATA_KEY, row));
			if (dimension === 'hour') {
				return [dimension, Array.from({ length: 24 }, (_, hour) => found.find((row) => row.key === String(hour)) ?? breakdownRow('hour', String(hour), null))];
			}
			return [dimension, found.sort(byVolume)];
		})
	) as Record<ConversionDimension, ConversionRow[]>;

	return {
		organization,
		range,
		totals: {
			created: total?.created ?? 0,
			returned: total?.returned ?? 0,
			paid: total?.paid ?? 0,
			abandoned: total?.abandoned ?? 0,
			conversion: conversionPercent(total?.paid ?? 0, total?.created ?? 0),
			failed: total?.failed ?? 0,
			pending: total?.pending ?? 0,
			withoutContext: total?.without_context ?? 0
		},
		timeToPay: { orders: total?.paid_timed ?? 0, medianSeconds: total?.median_seconds ?? null, p90Seconds: total?.p90_seconds ?? null },
		breakdowns
	};
}

function breakdownRow(dimension: ConversionDimension, key: string, row: GroupRow | null): ConversionRow {
	const created = row?.created ?? 0;
	const paid = row?.paid ?? 0;
	return { key, label: conversionKeyLabel(dimension, key), created, returned: row?.returned ?? 0, paid, abandoned: row?.abandoned ?? 0, conversion: conversionPercent(paid, created) };
}

/** The most orders first, «Sin datos» last, ties by name. */
function byVolume(a: ConversionRow, b: ConversionRow): number {
	if ((a.key === NO_DATA_KEY) !== (b.key === NO_DATA_KEY)) return a.key === NO_DATA_KEY ? 1 : -1;
	return b.created - a.created || a.label.localeCompare(b.label, 'es');
}
