const defaultUA = 'Octavia/1.0.0 (kj415j45/octavia)';

import { taggedLogger } from './logger';
import { Global } from './global';

const logger = taggedLogger('octavia');
const BOT_AUTH_ORIGIN = 'https://octavia.kj415j45.space';
const BOT_AUTH_DIRECTORY = `${BOT_AUTH_ORIGIN}/.well-known/http-message-signatures-directory`;
const SIGNATURE_TTL = 60;
const MAX_REDIRECTS = 20;
const encoder = new TextEncoder();

interface BotKey {
	privateKey: CryptoKey;
	publicJwk: { kty: 'OKP'; crv: 'Ed25519'; x: string };
	keyId: string;
}

function base64(bytes: ArrayBuffer): string {
	return btoa(Array.from(new Uint8Array(bytes), byte => String.fromCharCode(byte)).join(''));
}

async function digest(value: string): Promise<string> {
	return base64(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function botKey(): Promise<BotKey> {
	// Generate and store the private JWK without writing it to a file:
	// node --input-type=module -e 'const k = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]); console.log(JSON.stringify(await crypto.subtle.exportKey("jwk", k.privateKey)))' | npx wrangler secret put WEB_BOT_AUTH_PRIVATE_JWK
	const secret = Global.getEnv().WEB_BOT_AUTH_PRIVATE_JWK;
	if (!secret) throw new Error('Web Bot Auth key is not configured');
	const jwk: JsonWebKey = JSON.parse(secret);
	if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string' || typeof jwk.d !== 'string') {
		throw new Error('Invalid Web Bot Auth key');
	}
	const publicJwk = { crv: 'Ed25519' as const, kty: 'OKP' as const, x: jwk.x };
	const privateKey = await crypto.subtle.importKey('jwk', { ...publicJwk, d: jwk.d }, 'Ed25519', false, ['sign']);
	const keyId = (await digest(JSON.stringify(publicJwk))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
	return { privateKey, publicJwk, keyId };
}

async function signature(key: BotKey, components: [string, string][], tag: string): Promise<{ input: string; value: string }> {
	const now = Math.floor(Date.now() / 1000);
	const params = `(${components.map(([name]) => name).join(' ')});created=${now};expires=${now + SIGNATURE_TTL};keyid="${key.keyId}";alg="ed25519";tag="${tag}"`;
	const base = [...components.map(([name, value]) => `${name}: ${value}`), `"@signature-params": ${params}`].join('\n');
	const signed = await crypto.subtle.sign('Ed25519', key.privateKey, encoder.encode(base));
	return { input: `sig1=${params}`, value: `sig1=:${base64(signed)}:` };
}

async function signCrawlRequest(url: URL, method: string, headers: Headers, body?: string): Promise<void> {
	if (url.protocol !== 'https:') throw new Error('Web Bot Auth requires HTTPS');
	const key = await botKey();
	const agent = `"${BOT_AUTH_DIRECTORY}"`;
	const components: [string, string][] = [
		['"@method"', method],
		['"@authority"', url.host],
		['"@path"', url.pathname],
		['"@query"', url.search || '?'],
		['"signature-agent"', agent],
	];
	let contentDigest: string | undefined;
	if (body !== undefined) {
		contentDigest = `sha-256=:${await digest(body)}:`;
		components.push(['"content-digest"', contentDigest]);
	}
	const signed = await signature(key, components, 'web-bot-auth');
	headers.set('Signature-Agent', agent);
	headers.set('Signature-Input', signed.input);
	headers.set('Signature', signed.value);
	if (contentDigest) headers.set('Content-Digest', contentDigest);
}

export async function getBotAuthDirectory(request: Request): Promise<Response> {
	const url = new URL(request.url);
	if (url.origin !== BOT_AUTH_ORIGIN) return new Response('Not found', { status: 404 });
	try {
		const key = await botKey();
		const body = JSON.stringify({ keys: [key.publicJwk] });
		const contentDigest = `sha-256=:${await digest(body)}:`;
		const signed = await signature(key, [
			['"@authority";req', url.host],
			['"content-digest"', contentDigest],
		], 'http-message-signatures-directory');
		return new Response(body, {
			headers: {
				'Content-Type': 'application/http-message-signatures-directory+json',
				'Content-Digest': contentDigest,
				'Signature-Input': signed.input,
				'Signature': signed.value,
				'Cache-Control': 'no-store',
			},
		});
	} catch {
		logger.error('Web Bot Auth directory is unavailable: invalid or missing signing key');
		return new Response('Web Bot Auth directory unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
	}
}

interface CrawlRequestInit {
	method?: 'GET' | 'POST';
	headers?: HeadersInit;
	body?: string;
	signal: AbortSignal;
}

export async function crawlFetch(input: string, init: CrawlRequestInit): Promise<Response> {
	let url = new URL(input);
	let method: string = init.method ?? 'GET';
	let body = init.body;
	const headers = new Headers(init.headers);
	headers.set('User-Agent', headers.get('User-Agent') ?? defaultUA);
	for (const name of ['Signature-Agent', 'Signature-Input', 'Signature', 'Content-Digest']) headers.delete(name);

	for (let redirects = 0; ; redirects++) {
		let signedHeaders = new Headers(headers);
		try {
			await signCrawlRequest(url, method, signedHeaders, body);
		} catch {
			signedHeaders = new Headers(headers);
			logger.warn('Web Bot Auth signing failed; sending unsigned crawl request');
		}
		const response = await fetch(url.toString(), { method, headers: signedHeaders, body, signal: init.signal, redirect: 'manual' });
		if (![301, 302, 303, 307, 308].includes(response.status)) return response;
		const location = response.headers.get('Location');
		if (!location) return response;
		if (redirects >= MAX_REDIRECTS) {
			throw new Error('Too many crawl request redirects');
		}
		const next = new URL(location, url);
		if (next.protocol !== 'https:' && next.protocol !== 'http:') {
			throw new Error('Unsupported crawl redirect protocol');
		}
		if (next.origin !== url.origin) {
			headers.delete('Authorization');
			headers.delete('Cookie');
			headers.delete('Proxy-Authorization');
		}
		if ((response.status === 303 && method !== 'GET' && method !== 'HEAD') ||
			((response.status === 301 || response.status === 302) && method === 'POST')) {
			method = 'GET';
			body = undefined;
			headers.delete('Content-Type');
			headers.delete('Content-Length');
		}
		await response.body?.cancel();
		url = next;
	}
}

export enum Regions {
	CN_GF = 'cn_gf01',
	CN_BILI = 'cn_qd01',

	CN_CHT = 'os_cht',

	GLB_AS = 'os_asia',
	GLB_EU = 'os_euro',
	GLB_NA = 'os_usa',
}

class Octavia {
	readonly userAgent: string;

	constructor(userAgent?: string) {
		this.userAgent = userAgent ?? defaultUA;
	}

	protected getEndpoint(region: Regions) {
		switch (region) {
			case Regions.CN_GF:
			case Regions.CN_BILI:
				return 'https://bbs-api.miyoushe.com/community/ugc_community/web/api/level/full/info';
			case Regions.CN_CHT:
			case Regions.GLB_NA:
			case Regions.GLB_EU:
			case Regions.GLB_AS:
				return 'https://bbs-api-os.hoyolab.com/community/ugc_community/web/api/level/full/info';
			default:
				throw new Error(`Unsupported region: ${region}`);
		}
	}

	async getStageInfo(region: Regions, stageId: string) {
		if(!Object.values(Regions).includes(region)) {
			region = this.guidToRegion(stageId) ?? region;
		}

		const endpoint = this.getEndpoint(region);
		const payload = {
			region,
			level_id: stageId,
			agg_req_list: [{ api_name: 'level_detail' }, { api_name: 'developer_info' }, { api_name: 'reply_card' }, { api_name: 'config' }],
		};
		const data = await this.request('POST', endpoint, {}, payload);
		const resp_map = data.data.resp_map;
		logger.debug('Received stage info:', resp_map);

		if(resp_map.level_detail.retcode === StageNotFoundError.retcode){
			throw new StageNotFoundError(`Stage with ID ${stageId} not found in region ${region}`);
		}

		const levelDetail = resp_map.level_detail.data.level_detail_response.level_info;
		const developerInfo = resp_map.developer_info.data.developer_news_response;
		const replyCard = resp_map.reply_card.data.reply_card_response;

		const level = {
			region: levelDetail.region,
			id: levelDetail.level_id,
			meta: {
				name: levelDetail.level_name,
				description: levelDetail.desc,
				intro: levelDetail.level_intro,
				type: levelDetail.play_type,
				category: this.parseStageCategory(levelDetail.play_cate),
				tags: levelDetail.play_tags,
				players: {
					min: levelDetail.limit_play_num_min,
					max: levelDetail.limit_play_num_max,
					str: levelDetail.show_limit_play_num_str,
				},
				hotScore: levelDetail.hot_score,
				goodRate: levelDetail.good_rate,
				comments: replyCard.reply_count,
				cover: {
					images: [levelDetail.cover_img.url, ...levelDetail.images.map((img: any) => img.url)],
					videoCover: levelDetail.video_info.video_cover,
					video: levelDetail.video_info.video_url,
				},
			},
			version: {
				latest: developerInfo.latest_update.version,
				updateInfo: developerInfo.latest_update.content,
				changelog: developerInfo.update_list,
			},
		};
		const mysInfo = developerInfo.developer.mys_user_info;
		const hylInfo = developerInfo.developer.hyl_user_info;
		const gameUid = this.guidToUid(stageId)?.uid ?? null;
		const author = {
			game: {
				uid: gameUid,
				avatar: this.getValidAvatar(developerInfo.developer.game_avatar),
				name: developerInfo.developer.game_nickname,
			},
			mys: {
				aid: mysInfo?.aid || null,
				avatar: this.getValidAvatar(mysInfo?.avatar_url),
				name: mysInfo?.nickname || null,
			},
			hyl: {
				aid: hylInfo?.uid || null,
				avatar: this.getValidAvatar(hylInfo?.avatar_url),
				pendant: hylInfo?.pendant || null,
				name: hylInfo?.nickname || null,
			}
		};
		return {
			author,
			level,
		};
	}

	public guidToUid(guid: string | BigInt) {
		const GUID_MAGIC_NUMBER = 0x9C2BFB7Bn;

		try {
			const value = BigInt(guid.toString());
			const low32 = value & 0xFFFFFFFFn;
			const uid = BigInt.asUintN(32, low32 - GUID_MAGIC_NUMBER);
			const seq = value >> 32n;
			return { uid: Number(uid), seq: Number(seq) };
		} catch {
			return null;
		}
	}

	public uidToRegion(uid: string | number) {
		const value = uid.toString();
		if(value.length === 10) {
			if(value.startsWith('18')){
				return Regions.GLB_AS;
			}
		}

		if(value.length === 9) {
			const firstDigit = value[0];
			switch (firstDigit) {
				case '1':
				case '2':
				case '3':
				// case '4': // Not available for now
					return Regions.CN_GF;
				case '5':
					return Regions.CN_BILI;
				case '6':
					return Regions.GLB_NA
				case '7':
					return Regions.GLB_EU;
				case '8':
					return Regions.GLB_AS;
				case '9':
					return Regions.CN_CHT;
			}
		}
		return null;
	}

	public guidToRegion(guid: string | BigInt) {
		const uidInfo = this.guidToUid(guid);
		if(uidInfo) {
			return this.uidToRegion(uidInfo.uid);
		}
		return null;
	}

	protected getValidAvatar(avatar: string) {
		const knownDefaultAvatars = [
			'https://bbs-static.miyoushe.com/upload/op_manual_upload/ugc_community/1761034625041ugc_community_default_avatar.png',
			'https://bbs-static.miyoushe.com/upload/op_manual_upload/ugc_community/1769653604473developer_default_avatar.png',
			'https://fastcdn.hoyoverse.com/static-resource-v2/2026/02/03/d82e8dcf18900bc983428acc1e4961d2_279538261314927397.png',
		];

		if (!avatar || knownDefaultAvatars.includes(avatar)) {
			return null;
		}
		return avatar;
	}

	public getDefaultAvatar() {
		return 'https://bbs-static.miyoushe.com/upload/op_manual_upload/ugc_community/1769653604473developer_default_avatar.png';
	}

	protected parseStageCategory(category: string) {
		switch (category) {
			case 'LEVEL_CATE_LONG_TERM':
				return '长线游玩';
			case 'LEVEL_CATE_QUICK_EXPERIENCE':
				return '轻量趣味';
			default:
				return category;
		}
	}

	protected async request(method: 'POST', endpoint: string, query: Record<string, any>, payload: any): Promise<any> {
		const url = new URL(endpoint);
		Object.keys(query).forEach((key) => url.searchParams.append(key, query[key]));

		try {
			const response = await crawlFetch(url.toString(), {
				method,
				headers: {
					'User-Agent': this.userAgent,
					'Content-Type': 'application/json',
					'X-Rpc-Language': 'zh-cn',
				},
				body: JSON.stringify(payload),
				signal: AbortSignal.timeout(3000),
			});

			const jsonDoc = await response.json();

			return jsonDoc;
		} catch (error) {
			logger.error('Request error:', error);
			throw error;
		}
	}
}

export class StageNotFoundError extends Error {
	static readonly retcode = -2000431;
	constructor(message: string) {
		super(message);
		this.name = 'StageNotFoundError';
	}
}

export const octavia = new Octavia();
export default octavia;
