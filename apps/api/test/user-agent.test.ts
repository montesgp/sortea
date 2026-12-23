import { describe, expect, it } from 'vitest';
import { parseUserAgent } from '../src/lib/user-agent';

/**
 * The purchase context reads the app, the browser, the device and the system from the user agent
 * (odd/tasks/checkout-insights.md S2), without a dependency: the in-app browsers of the networks the
 * organization posts on are what explains a lost payment, so they are told apart first.
 */
const agents = {
	instagramIos:
		'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 334.0.4.32.98 (iPhone14,5; iOS 17_5; es_AR; es; scale=3.00; 1170x2532; 606160637)',
	instagramAndroid:
		'Mozilla/5.0 (Linux; Android 13; SM-A135M Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36 Instagram 334.0.0.42.95 Android (33/13; 450dpi; 1080x2208; samsung; SM-A135M; a13; exynos850; es_US; 606218345)',
	facebookAndroid:
		'Mozilla/5.0 (Linux; Android 14; moto g54 5G Build/U1TDS34.94-12-7-1; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/470.0.0.43.108;]',
	facebookIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/466.0.0.41.104;FBBV/602417547;FBDV/iPhone13,2;FBMD/iPhone;FBSN/iOS;FBSV/17.4;FBSS/3;FBID/phone;FBLC/es_LA;FBOP/5;FBRV/604000000]',
	messengerIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/458.0.0.36.108;FBBV/590000000;FBDV/iPhone12,1;FBMD/iPhone;FBSN/iOS;FBSV/16.6]',
	tiktokAndroid:
		'Mozilla/5.0 (Linux; Android 12; 2201117TL Build/SKQ1.211103.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.193 Mobile Safari/537.36 trill_340103 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/musical_ly app_version/34.1.3 ByteLocale/es ByteFullLocale/es Region/AR BytedanceWebview/d8a21c6',
	whatsappAndroid: 'Mozilla/5.0 (Linux; Android 11; moto e(7) Build/RPGS31.Q1-58-17; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0.6045.163 Mobile Safari/537.36 WhatsApp/2.23.25.83',
	otherWebView: 'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.0.0 Mobile Safari/537.36 Line/13.20.1',
	chromeAndroid: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
	samsung: 'Mozilla/5.0 (Linux; Android 13; SAMSUNG SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
	safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
	chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
	ipad: 'Mozilla/5.0 (iPad; CPU OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
	androidTablet: 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
	edgeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0',
	chromeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
	firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:127.0) Gecko/20100101 Firefox/127.0',
	safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
	operaLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 OPR/111.0.0.0',
	chromebook: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
};

describe('parseUserAgent', () => {
	it.each([
		['instagramIos', { inApp: 'instagram', browser: 'WebView', device: 'mobile', os: 'iOS' }],
		['instagramAndroid', { inApp: 'instagram', browser: 'WebView', device: 'mobile', os: 'Android' }],
		['facebookAndroid', { inApp: 'facebook', browser: 'WebView', device: 'mobile', os: 'Android' }],
		['facebookIos', { inApp: 'facebook', browser: 'WebView', device: 'mobile', os: 'iOS' }],
		['messengerIos', { inApp: 'messenger', browser: 'WebView', device: 'mobile', os: 'iOS' }],
		['tiktokAndroid', { inApp: 'tiktok', browser: 'WebView', device: 'mobile', os: 'Android' }],
		['whatsappAndroid', { inApp: 'whatsapp', browser: 'WebView', device: 'mobile', os: 'Android' }],
		['otherWebView', { inApp: 'other', browser: 'WebView', device: 'mobile', os: 'Android' }],
		['chromeAndroid', { inApp: null, browser: 'Chrome', device: 'mobile', os: 'Android' }],
		['samsung', { inApp: null, browser: 'Samsung Internet', device: 'mobile', os: 'Android' }],
		['safariIphone', { inApp: null, browser: 'Safari', device: 'mobile', os: 'iOS' }],
		['chromeIos', { inApp: null, browser: 'Chrome', device: 'mobile', os: 'iOS' }],
		['ipad', { inApp: null, browser: 'Safari', device: 'tablet', os: 'iOS' }],
		['androidTablet', { inApp: null, browser: 'Chrome', device: 'tablet', os: 'Android' }],
		['edgeWindows', { inApp: null, browser: 'Edge', device: 'desktop', os: 'Windows' }],
		['chromeWindows', { inApp: null, browser: 'Chrome', device: 'desktop', os: 'Windows' }],
		['firefoxMac', { inApp: null, browser: 'Firefox', device: 'desktop', os: 'macOS' }],
		['safariMac', { inApp: null, browser: 'Safari', device: 'desktop', os: 'macOS' }],
		['operaLinux', { inApp: null, browser: 'Opera', device: 'desktop', os: 'Linux' }],
		['chromebook', { inApp: null, browser: 'Chrome', device: 'desktop', os: 'ChromeOS' }]
	] as const)('%s', (name, expected) => {
		expect(parseUserAgent(agents[name])).toEqual(expected);
	});

	it('tells nothing without a user agent or from one it does not know', () => {
		const none = { inApp: null, browser: null, device: null, os: null };
		expect(parseUserAgent(null)).toEqual(none);
		expect(parseUserAgent('')).toEqual(none);
		expect(parseUserAgent('curl/8.4.0')).toEqual(none);
	});
});
