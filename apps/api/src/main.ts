import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '@sortea/db';
import { createObjectStore } from '@sortea/db/object-store';
import { parseKeyRing } from '@sortea/domain/server';
import { buildApp } from './app';
import { loadConfig } from './config';
import { createDrandClient, parseRelays } from './lib/drand';
import { createDbIpGeo, disabledGeo } from './lib/geo-ip';
import { fillMissingLocations } from './lib/checkout-context';
import { listenDualStack } from './listen';
import { createMercadoPagoProvider } from './payments/mercadopago';
import { createPaymentSimulator } from './payments/simulator';
import { createS3FileStorage, createS3MediaStorage } from './storage';

const config = loadConfig();
const db = createDatabase(config.DATABASE_URL);
const bucket = createObjectStore({
	endpoint: config.S3_ENDPOINT ?? null,
	region: config.S3_REGION,
	bucket: config.S3_BUCKET,
	accessKeyId: config.S3_ACCESS_KEY_ID,
	secretAccessKey: config.S3_SECRET_ACCESS_KEY,
	forcePathStyle: config.S3_FORCE_PATH_STYLE
});
const simulator = config.PAYMENTS_FAKE_PROVIDER ? createPaymentSimulator({ webOrigin: config.WEB_FALLBACK_ORIGIN }) : null;

// DB-IP Lite City, cached under the OS temp directory; only the database is downloaded, no address leaves (ADR 0028).
const geo = config.GEOIP_ENABLED
	? createDbIpGeo({ dir: join(tmpdir(), 'sortea-geoip'), fetch, now: () => new Date(), log: (message, details) => app.log.warn(details ?? {}, message) })
	: disabledGeo;
const app = await buildApp(
	{
		// The purchase ticket follows a logo's /media redirect only to the bucket this API serves from (ADR 0023);
		// MEDIA_PUBLIC_ORIGIN overrides it.
		config: { ...config, MEDIA_PUBLIC_ORIGIN: config.MEDIA_PUBLIC_ORIGIN ?? bucket.origin },
		db,
		keyRing: parseKeyRing(config.SECRETS_KEY_RING),
		// The provider only warns after the app exists, so the warning can use its logger.
		payments: simulator ?? createMercadoPagoProvider(fetch, () => new Date(), (message, details) => {
			try {
				app.log.warn(details, message);
			} catch {
				// A logging failure must never fail the order read that only wanted to warn.
			}
		}),
		simulator,
		storage: createS3FileStorage(bucket),
		media: createS3MediaStorage(bucket),
		now: () => new Date(),
		drand: createDrandClient({
			relays: parseRelays(config.DRAND_RELAYS),
			onRelayError: (relay, reason) => app.log.warn({ relay, reason }, 'drand relay did not give the round')
		}),
		geo
	},
	{ logger: true }
);

const shutdown = async () => {
	await app.close();
	await db.close();
	process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await listenDualStack(app, config.API_PORT, config.API_HOST);
if (simulator) app.log.warn('Payment simulator enabled: payments are not real');
// Load the geolocation database now, then locate the contexts recorded while it was missing (checkout-insights L9).
geo.warm?.();
void geo
	.settled?.()
	.then(() => fillMissingLocations(db, geo, new Date()))
	.then((filled) => filled && app.log.info({ filled }, 'purchase context locations filled'))
	.catch((error: unknown) => app.log.warn({ reason: (error as { code?: string } | null)?.code ?? 'unknown' }, 'purchase context locations not filled'));
// The web must allow this origin for redirects and in its CSP (MEDIA_PUBLIC_ORIGIN, README "Deploy").
app.log.info({ bucket: bucket.location, origin: bucket.origin }, 'Files are served from the S3 bucket');
