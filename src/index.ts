import { getStageInfo } from './apis/stage_info';
import { InvalidSearchFieldsError, searchStages } from './apis/stage_search';
import { getBotAuthDirectory, StageNotFoundError } from './octavia';
import { getStatusData } from './apis/status';
import { getAuthorInfo } from './apis/author';
import { getActivityStageGuids } from './apis/activity';
import { getRandomStageGuid } from './apis/random';
import { handleMaintain } from './apis/maintain';
import { runScheduled } from './scheduled';
import { Global } from './global';
import { taggedLogger } from './logger';
import { getSearchIp, issueSearchToken, SearchAuthError, verifySearchToken } from './apis/search_auth';

// Optional secret
declare global {
	interface Env {
		STAGE_SEARCH_RATE_LIMIT_MESSAGE?: string;
		WEB_BOT_AUTH_PRIVATE_JWK?: string;
	}
}

const logger = taggedLogger('Main');

export default {
	async fetch(request, env, ctx): Promise<Response> {
		Global.setEnv(env);
		Global.setCtx(ctx);
		if (request.method === 'OPTIONS') {
			return new Response(null, { headers: corsHeaders });
		}
		try {
			const url = new URL(request.url);
			if (url.pathname === '/.well-known/http-message-signatures-directory' && request.method === 'GET') {
				return await getBotAuthDirectory(request);
			}
			if (url.pathname === '/api/maintain' && request.method === 'POST') {
				return await handleMaintain(request);
			}
			if (url.pathname === '/api/search/auth' && request.method === 'POST') {
				const ip = getSearchIp(request);
				let body: unknown;
				try {
					body = await request.json();
				} catch (error) {
					if (error instanceof SyntaxError) return JSONResponse({ error: 'Invalid JSON body' }, { status: 400 });
					throw error;
				}
				if (!body || typeof body !== 'object' || !('turnstile_token' in body) || typeof body.turnstile_token !== 'string') {
					return JSONResponse({ error: 'Turnstile verification is required' }, { status: 400 });
				}
				const data = await issueSearchToken(body.turnstile_token, ip);
				return JSONResponse(data, { headers: { 'Cache-Control': 'no-store' } });
			}
			if (url.pathname.startsWith('/api/') && request.method === 'GET') {
				const endpoint = url.pathname.replace('/api/', '');
				switch (endpoint) {
					case 'test': {
						return new Response('API is working!');
					}
					case 'random': {
						const guid = await getRandomStageGuid();
						if (guid === null) {
							return JSONResponse({ error: 'No stages available' }, { status: 404 });
						}
						return JSONResponse({ guid }, { headers: { 'Cache-Control': 'no-store' } });
					}
					case 'stage': {
						const region = url.searchParams.get('region') || '';
						const stageId = url.searchParams.get('id') || '';
						try {
							const data = await getStageInfo(region, stageId);
							return JSONResponse(data);
						} catch (e) {
							if (e instanceof StageNotFoundError) {
								return JSONResponse({ error: 'not_found' }, { status: 404 });
							}
							logger.error('Stage API error:', e);
							return JSONResponse({ error: 'upstream_error' }, { status: 503 });
						}
					}
					case 'search/stage': {
						const subject = await verifySearchToken(request.headers.get('Authorization'), getSearchIp(request));
						const { success } = await env.STAGE_SEARCH_RATE_LIMITER.limit({
							key: subject,
						});
						if (!success) {
							const error =
								env.STAGE_SEARCH_RATE_LIMIT_MESSAGE?.trim() || 'Rate limit exceeded';
							return JSONResponse({ error }, { status: 429 });
						}
						const keyword = url.searchParams.get('q') || '';
						if (!keyword.trim()) {
							return JSONResponse({ error: 'Search keyword is required' }, { status: 400 });
						}
						const page = url.searchParams.get('page');
						try {
							const data = await searchStages(keyword, page, url.searchParams.get('fields'));
							return JSONResponse(data, { headers: { 'Cache-Control': 'no-store' } });
						} catch (error) {
							if (error instanceof InvalidSearchFieldsError) {
								return JSONResponse({ error: error.message }, { status: 400 });
							}
							throw error;
						}
					}
					case 'bonus': {
						const hash = url.searchParams.get('hash') || '';
						const data = await env.kv.get(hash);
						return TextResponse(data || '');
					}
					case 'status': {
						const data = await getStatusData();
						return JSONResponse(data);
					}
					case 'author': {
						const id = url.searchParams.get('id') || '';
						const data = await getAuthorInfo(id);
						return JSONResponse(data);
					}
					case 'activity': {
						const id = url.searchParams.get('id') || '';
						if (!id) {
							return JSONResponse({ error: 'Activity ID is required' }, { status: 400 });
						}
						const data = await getActivityStageGuids(id);
						return JSONResponse(data);
					}
					default: {
						return new Response('API endpoint not found', { status: 404 });
					}
				}
			}

			return new Response('not found', { status: 404 });
		} catch (e) {
			if (e instanceof SearchAuthError) {
				return JSONResponse({ error: e.message }, { status: e.status, headers: { 'Cache-Control': 'no-store' } });
			}
			logger.error('Unhandled fetch error:', e);
			return new Response(null, { status: 500 });
		}
	},

	async scheduled(controller, env, ctx) {
		Global.setEnv(env);
		Global.setCtx(ctx);

		try {
			await runScheduled(controller.cron);
		} catch (e) {
			logger.error('Unhandled scheduled error:', e);
			throw e;
		}
	},
} satisfies ExportedHandler<Env>;

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, Authorization',
	'Access-Control-Max-Age': '86400',
};

function TextResponse(text: string, init: ResponseInit = {}): Response {
	return new Response(text, {
		...init,
		headers: {
			'Content-Type': 'text/plain',
			...corsHeaders,
			...(init.headers || {}),
		},
	});
}

function JSONResponse(data: any, init: ResponseInit = {}): Response {
	return new Response(JSON.stringify(data), {
		...init,
		headers: {
			'Content-Type': 'application/json',
			...corsHeaders,
			...(init.headers || {}),
		},
	});
}
