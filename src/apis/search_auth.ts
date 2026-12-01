import { Global } from '../global';
import { taggedLogger } from '../logger';

const logger = taggedLogger('api:search_auth');
const encoder = new TextEncoder();
const TOKEN_TTL = 15 * 60;
const JWT_HEADER = { alg: 'HS256', typ: 'JWT' };

export class SearchAuthError extends Error {
	constructor(message: string, public readonly status: number) {
		super(message);
	}
}

function getSigningSecret(): string {
	const secret = Global.getEnv().SEARCH_JWT_SECRET;
	if (!secret || encoder.encode(secret).length < 32) {
		logger.error('SEARCH_JWT_SECRET must contain at least 32 bytes');
		throw new SearchAuthError('Search authentication is unavailable', 503);
	}
	return secret;
}

function isSearchAuthDisabled(): boolean {
	const env = Global.getEnv();
	return !env.TURNSTILE_SECRET_KEY?.trim() && !env.SEARCH_JWT_SECRET?.trim();
}

function base64url(bytes: Uint8Array): string {
	return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
		.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64url(value: string): Uint8Array {
	if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) {
		throw new Error('Invalid base64url');
	}
	const decoded = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
	return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
}

async function signingKey(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export function getSearchIp(request: Request): string {
	const ip = request.headers.get('CF-Connecting-IP')?.trim();
	if (!ip) {
		throw new SearchAuthError('Client IP is unavailable', 400);
	}
	return ip;
}

async function verifyTurnstile(token: string, ip: string): Promise<void> {
	const secret = Global.getEnv().TURNSTILE_SECRET_KEY;
	if (!secret || !secret.trim()) {
		logger.error('TURNSTILE_SECRET_KEY is not configured');
		throw new SearchAuthError('Search authentication is unavailable', 503);
	}
	if (!token || token.length > 2048) {
		throw new SearchAuthError('Turnstile verification is required', 400);
	}

	let result: { success?: boolean; 'error-codes'?: string[] };
	try {
		const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ secret, response: token, remoteip: ip }),
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) throw new Error(`Siteverify returned HTTP ${response.status}`);
		result = await response.json();
		if (!result || typeof result.success !== 'boolean') throw new Error('Invalid Siteverify response');
	} catch (error) {
		logger.error('Turnstile verification service failed:', error);
		throw new SearchAuthError('Search authentication is unavailable', 503);
	}
	if (!result.success) {
		if (result['error-codes']?.some((code) => ['missing-input-secret', 'invalid-input-secret', 'internal-error', 'bad-request'].includes(code))) {
			logger.error('Turnstile verification service error:', result['error-codes']);
			throw new SearchAuthError('Search authentication is unavailable', 503);
		}
		throw new SearchAuthError('Turnstile verification failed', 403);
	}
}

export async function issueSearchToken(token: string, ip: string): Promise<{ token: string; expires_in: number }> {
	const authDisabled = isSearchAuthDisabled();
	const jwtSecret = authDisabled ? 'octavia' : getSigningSecret();
	if (!authDisabled) {
		await verifyTurnstile(token, ip);
	}
	const now = Math.floor(Date.now() / 1000);
	const header = base64url(encoder.encode(JSON.stringify(JWT_HEADER)));
	const payload = base64url(encoder.encode(JSON.stringify({
		sub: `ip:${ip}`, iat: now, exp: now + TOKEN_TTL, iss: 'octavia', aud: 'stage-search',
	})));
	const data = `${header}.${payload}`;
	const signature = await crypto.subtle.sign('HMAC', await signingKey(jwtSecret), encoder.encode(data));
	return { token: `${data}.${base64url(new Uint8Array(signature))}`, expires_in: TOKEN_TTL };
}

export async function verifySearchToken(authorization: string | null, ip: string): Promise<string> {
	const env = Global.getEnv();
	if (isSearchAuthDisabled()) {
		return `ip:${ip}`;
	}
	if (!env.TURNSTILE_SECRET_KEY?.trim()) {
		logger.error('TURNSTILE_SECRET_KEY is not configured');
		throw new SearchAuthError('Search authentication is unavailable', 503);
	}
	const secret = getSigningSecret();
	const match = authorization?.match(/^Bearer ([A-Za-z0-9_.-]+)$/i);
	if (!match || match[1].length > 4096) throw new SearchAuthError('Invalid search token', 401);
	const parts = match[1].split('.');
	if (parts.length !== 3) throw new SearchAuthError('Invalid search token', 401);
	let header: { alg?: unknown; typ?: unknown };
	let payload: { sub?: unknown; iat?: unknown; exp?: unknown; iss?: unknown; aud?: unknown };
	let signature: Uint8Array;
	try {
		const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
		header = JSON.parse(decoder.decode(decodeBase64url(parts[0])));
		payload = JSON.parse(decoder.decode(decodeBase64url(parts[1])));
		signature = decodeBase64url(parts[2]);
	} catch {
		throw new SearchAuthError('Invalid search token', 401);
	}
	if (!header || header.alg !== 'HS256' || header.typ !== 'JWT' || !payload) {
		throw new SearchAuthError('Invalid search token', 401);
	}
	const verified = await crypto.subtle.verify('HMAC', await signingKey(secret), signature, encoder.encode(`${parts[0]}.${parts[1]}`));
	const now = Math.floor(Date.now() / 1000);
	if (!verified || payload.sub !== `ip:${ip}` || payload.iss !== 'octavia' || payload.aud !== 'stage-search'
		|| typeof payload.iat !== 'number' || !Number.isInteger(payload.iat) || payload.iat > now
		|| typeof payload.exp !== 'number' || !Number.isInteger(payload.exp) || payload.exp <= now
		|| payload.exp - payload.iat !== TOKEN_TTL) {
		throw new SearchAuthError('Invalid search token', 401);
	}
	return payload.sub;
}
