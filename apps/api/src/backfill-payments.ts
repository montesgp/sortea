import { createDatabase } from '@sortea/db';
import { parseKeyRing } from '@sortea/domain/server';
import { BackfillRefusedError, backfillPayments, parseBackfillArgs } from './payments/backfill';
import { createMercadoPagoProvider } from './payments/mercadopago';

/**
 * Re-reads Mercado Pago for one organization's paid orders and fills the operation number and the missing
 * direct-link buyer data (odd/tasks/order-buyer-data.md T1, `backfillPayments`), in the environment that
 * DATABASE_URL and SECRETS_KEY_RING point to (the api service's own variables, README "Operator commands"):
 *
 *   node dist/backfill-payments.js <organization-slug>           # counts what it would change
 *   node dist/backfill-payments.js <organization-slug> --apply   # changes it
 *
 * It prints counts only: no names, documents, phones or credentials.
 */
async function main(): Promise<void> {
	const args = parseBackfillArgs(process.argv.slice(2));
	const url = process.env.DATABASE_URL;
	const keyRing = process.env.SECRETS_KEY_RING;
	if (!url || !keyRing) throw new BackfillRefusedError('DATABASE_URL and SECRETS_KEY_RING must be set, as in the api service');
	// The simulator keeps its orders in the running API's memory: there is nothing here to read.
	if (process.env.PAYMENTS_FAKE_PROVIDER === 'true') throw new BackfillRefusedError('The payment simulator is on (PAYMENTS_FAKE_PROVIDER): there is no Mercado Pago to read');
	const db = createDatabase(url, { max: 1 });
	try {
		console.log(`Database: ${new URL(url).host}  Organization: ${args.organizationSlug}  ${args.apply ? 'Applying' : 'Dry run (add --apply to change)'}`);
		const counts = await backfillPayments({ db, payments: createMercadoPagoProvider(), keyRing: parseKeyRing(keyRing) }, args.organizationSlug, { apply: args.apply });
		const verb = args.apply ? 'Filled' : 'Would fill';
		console.log(`Payments read: ${counts.orders} (unreadable, left as they were: ${counts.unreadable})`);
		console.log(`${verb}: ${counts.operationIds} operation numbers, ${counts.names} buyer names (${counts.cardNames} from the card holder), ${counts.phones} phones, ${counts.contactNames} contact names`);
	} finally {
		await db.close();
	}
}

try {
	await main();
} catch (error) {
	// Only the message: a database error object carries the query's parameters, buyer data included.
	console.error(error instanceof BackfillRefusedError ? error.message : error instanceof Error ? `${error.name}: ${error.message}` : 'Backfill failed');
	process.exitCode = 1;
}
