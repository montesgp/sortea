import type { DeviceType, InAppApp } from '@sortea/domain';

export interface ParsedUserAgent {
	inApp: InAppApp | null;
	browser: string | null;
	device: DeviceType | null;
	os: string | null;
}

/**
 * What a user agent says about the buyer's browser (odd/tasks/checkout-insights.md S2), read with a
 * few patterns instead of a dependency. The in-app browsers of the networks come first: Messenger
 * before Facebook, whose tokens it shares. An Android WebView (`; wv)`) or an iOS page without the
 * `Safari/` token is an app's browser, reported as `WebView`. Only families are kept, never versions.
 */
export function parseUserAgent(userAgent: string | null): ParsedUserAgent {
	const ua = userAgent ?? '';
	const os = osOf(ua);
	const inApp = inAppOf(ua);
	return { inApp, browser: os || inApp ? browserOf(ua, inApp, os) : null, device: deviceOf(ua, os), os };
}

const IN_APP: readonly [InAppApp, RegExp][] = [
	['instagram', /\bInstagram\b/i],
	['messenger', /FBAN\/Messenger|FB_IAB\/MESSENGER|\bMessengerFor|\bOrca-Android/i],
	['facebook', /FBAN\/|FBAV\/|FB_IAB\/|FBIOS|FB4A/i],
	['tiktok', /musical_ly|BytedanceWebview|\btrill_|\bTikTok\b/i],
	['whatsapp', /\bWhatsApp\//i],
	['other', /\bLine\/|Snapchat|Twitter|Pinterest|Telegram|\bGSA\/|; wv\)/i]
];

function inAppOf(ua: string): InAppApp | null {
	return IN_APP.find(([, pattern]) => pattern.test(ua))?.[0] ?? null;
}

function osOf(ua: string): string | null {
	if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
	if (/Android/.test(ua)) return 'Android';
	if (/Windows NT|Windows Phone/.test(ua)) return 'Windows';
	if (/CrOS/.test(ua)) return 'ChromeOS';
	if (/Macintosh|Mac OS X/.test(ua)) return 'macOS';
	if (/Linux|X11/.test(ua)) return 'Linux';
	return null;
}

function browserOf(ua: string, inApp: InAppApp | null, os: string | null): string | null {
	const webView = /; wv\)/.test(ua) || (os === 'iOS' && !/Safari\//.test(ua));
	if (inApp || webView) return 'WebView';
	if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
	if (/\bEdg(e|A|iOS)?\//.test(ua)) return 'Edge';
	if (/\bOPR\/|\bOpera\b/.test(ua)) return 'Opera';
	if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
	if (/CriOS\/|Chrome\//.test(ua)) return 'Chrome';
	if (/Safari\//.test(ua) && /Version\//.test(ua)) return 'Safari';
	return null;
}

function deviceOf(ua: string, os: string | null): DeviceType | null {
	if (/iPad|Tablet/.test(ua) || (os === 'Android' && !/Mobile/.test(ua))) return 'tablet';
	if (/Mobi|iPhone|iPod|Android|Windows Phone/.test(ua)) return 'mobile';
	return os ? 'desktop' : null;
}
