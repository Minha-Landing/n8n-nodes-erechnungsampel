import type { IDataObject } from 'n8n-workflow';

const PDF_MAGIC = '%PDF-';

export function normalizeBaseUrl(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) {
		return 'https://api.erechnungsampel.de';
	}
	return trimmed.replace(/\/+$/, '');
}

export function detectInvoiceContentType(
	buffer: Buffer,
	mimeType?: string,
	fileName?: string,
): 'application/pdf' | 'application/xml' {
	const normalizedMime = (mimeType ?? '').toLowerCase().split(';')[0].trim();
	if (normalizedMime === 'application/pdf') {
		return 'application/pdf';
	}
	if (normalizedMime === 'application/xml' || normalizedMime === 'text/xml') {
		return 'application/xml';
	}

	const normalizedName = (fileName ?? '').toLowerCase().trim();
	if (normalizedName.endsWith('.pdf')) {
		return 'application/pdf';
	}
	if (normalizedName.endsWith('.xml')) {
		return 'application/xml';
	}

	if (buffer.length >= PDF_MAGIC.length && buffer.subarray(0, PDF_MAGIC.length).toString('ascii') === PDF_MAGIC) {
		return 'application/pdf';
	}

	return 'application/xml';
}

export function readHeader(headers: Record<string, unknown> | undefined, name: string): string | undefined {
	if (!headers) {
		return undefined;
	}
	const target = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() !== target) {
			continue;
		}
		if (Array.isArray(value)) {
			const first = value[0];
			return typeof first === 'string' ? first : undefined;
		}
		if (typeof value === 'string') {
			return value;
		}
		if (typeof value === 'number') {
			return String(value);
		}
	}
	return undefined;
}

export function parseContentDispositionFilename(header: string | undefined, fallback: string): string {
	if (!header) {
		return fallback;
	}
	const utf8Match = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(header);
	if (utf8Match?.[1]) {
		try {
			return sanitizeFilename(decodeURIComponent(utf8Match[1]), fallback);
		} catch {
			return fallback;
		}
	}
	const quotedMatch = /filename\s*=\s*"([^"]+)"/i.exec(header);
	if (quotedMatch?.[1]) {
		return sanitizeFilename(quotedMatch[1], fallback);
	}
	const plainMatch = /filename\s*=\s*([^;\s]+)/i.exec(header);
	if (plainMatch?.[1]) {
		return sanitizeFilename(plainMatch[1], fallback);
	}
	return fallback;
}

function sanitizeFilename(candidate: string, fallback: string): string {
	const cleaned = candidate.replace(/[/\\]/g, '').trim();
	return cleaned || fallback;
}

export function decodeReportHeader(header: string | undefined): IDataObject | null {
	if (!header) {
		return null;
	}
	try {
		const jsonText = Buffer.from(header.trim(), 'base64url').toString('utf8');
		const parsed: unknown = JSON.parse(jsonText);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as IDataObject;
		}
		return null;
	} catch {
		return null;
	}
}

export function parseIntegerHeader(header: string | undefined): number | null {
	if (!header) {
		return null;
	}
	const parsed = Number.parseInt(header, 10);
	return Number.isNaN(parsed) ? null : parsed;
}

export function generateIdempotencyKey(itemIndex: number): string {
	const timestamp = Date.now().toString(36);
	const random = Math.random().toString(36).slice(2, 10);
	return `n8n-${timestamp}-${itemIndex}-${random}`;
}

export function parseConversionId(raw: string): string {
	return raw.trim();
}

export function parseBufferBody(body: unknown): Buffer {
	if (Buffer.isBuffer(body)) {
		return body;
	}
	if (body instanceof ArrayBuffer) {
		return Buffer.from(body);
	}
	if (ArrayBuffer.isView(body)) {
		return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
	}
	if (typeof body === 'string') {
		return Buffer.from(body, 'binary');
	}
	return Buffer.alloc(0);
}

export interface ApiProblemOutput extends IDataObject {
	error: string;
	statusCode?: number;
	code?: string;
	detail?: string;
	requestId?: string;
}

function tryDecodeJsonRecord(raw: unknown): Record<string, unknown> | null {
	if (!raw) {
		return null;
	}
	if (typeof raw === 'object' && !Buffer.isBuffer(raw) && !(raw instanceof ArrayBuffer) && !ArrayBuffer.isView(raw) && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	let text = '';
	if (typeof raw === 'string') {
		text = raw;
	} else if (Buffer.isBuffer(raw)) {
		text = raw.toString('utf8');
	} else if (raw instanceof ArrayBuffer) {
		text = Buffer.from(raw).toString('utf8');
	} else if (ArrayBuffer.isView(raw)) {
		text = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8');
	}
	const trimmed = text.trim();
	if (!trimmed.startsWith('{')) {
		return null;
	}
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
		return null;
	} catch {
		return null;
	}
}

export function extractApiProblem(error: unknown): ApiProblemOutput {
	const fallbackMessage = error instanceof Error ? error.message : String(error);
	if (!error || typeof error !== 'object') {
		return { error: fallbackMessage };
	}

	const err = error as Record<string, unknown>;
	const cause = err.cause && typeof err.cause === 'object' ? (err.cause as Record<string, unknown>) : undefined;
	const response =
		(err.response && typeof err.response === 'object' ? (err.response as Record<string, unknown>) : undefined) ??
		(cause?.response && typeof cause.response === 'object'
			? (cause.response as Record<string, unknown>)
			: undefined);

	const rawStatus =
		err.httpCode ?? err.statusCode ?? response?.status ?? response?.statusCode ?? cause?.statusCode;
	let statusCode: number | undefined;
	if (typeof rawStatus === 'number' && Number.isFinite(rawStatus)) {
		statusCode = rawStatus;
	} else if (typeof rawStatus === 'string') {
		const parsedStatus = Number.parseInt(rawStatus, 10);
		if (!Number.isNaN(parsedStatus)) {
			statusCode = parsedStatus;
		}
	}

	const bodyCandidates: unknown[] = [
		response?.data,
		response?.body,
		err.body,
		cause?.body,
		err.description,
	];
	let problem: Record<string, unknown> | null = null;
	for (const candidate of bodyCandidates) {
		const decoded = tryDecodeJsonRecord(candidate);
		if (decoded && (typeof decoded.detail === 'string' || typeof decoded.code === 'string' || typeof decoded.title === 'string')) {
			problem = decoded;
			break;
		}
	}

	const code = typeof problem?.code === 'string' && problem.code.trim() ? problem.code.trim() : undefined;
	const detail =
		typeof problem?.detail === 'string' && problem.detail.trim()
			? problem.detail.trim()
			: typeof problem?.title === 'string' && problem.title.trim()
				? problem.title.trim()
				: undefined;

	const responseHeaders =
		response?.headers && typeof response.headers === 'object'
			? (response.headers as Record<string, unknown>)
			: undefined;
	const requestId =
		(typeof problem?.request_id === 'string' && problem.request_id.trim()
			? problem.request_id.trim()
			: undefined) ?? readHeader(responseHeaders, 'x-request-id');

	const out: ApiProblemOutput = {
		error: detail ?? fallbackMessage,
	};
	if (statusCode !== undefined) {
		out.statusCode = statusCode;
	}
	if (code) {
		out.code = code;
	}
	if (detail) {
		out.detail = detail;
	}
	if (requestId) {
		out.requestId = requestId;
	}
	return out;
}
