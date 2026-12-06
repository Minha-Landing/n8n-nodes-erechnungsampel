import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const helpers = require('../dist/nodes/ERechnungsAmpel/helpers.js');

test('normalizeBaseUrl trims whitespace and trailing slashes', () => {
	assert.equal(helpers.normalizeBaseUrl(' https://api.erechnungsampel.de/// '), 'https://api.erechnungsampel.de');
	assert.equal(helpers.normalizeBaseUrl(''), 'https://api.erechnungsampel.de');
});

test('detectInvoiceContentType handles mimeType, extension, and magic bytes', () => {
	const pdfBytes = Buffer.from('%PDF-1.7\n...');
	const xmlBytes = Buffer.from('<?xml version="1.0"?><Invoice/>');

	assert.equal(helpers.detectInvoiceContentType(xmlBytes, 'application/pdf', 'x.xml'), 'application/pdf');
	assert.equal(helpers.detectInvoiceContentType(pdfBytes, 'text/xml; charset=utf-8', 'x.pdf'), 'application/xml');
	assert.equal(helpers.detectInvoiceContentType(xmlBytes, 'application/octet-stream', 'invoice.PDF'), 'application/pdf');
	assert.equal(helpers.detectInvoiceContentType(pdfBytes, 'application/octet-stream', 'invoice.xml'), 'application/xml');
	assert.equal(helpers.detectInvoiceContentType(pdfBytes, undefined, undefined), 'application/pdf');
	assert.equal(helpers.detectInvoiceContentType(xmlBytes, undefined, undefined), 'application/xml');
});

test('parseContentDispositionFilename extracts quoted, plain, and UTF-8 names safely', () => {
	assert.equal(
		helpers.parseContentDispositionFilename('attachment; filename="rechnung.pdf"', 'fallback.pdf'),
		'rechnung.pdf',
	);
	assert.equal(
		helpers.parseContentDispositionFilename('attachment; filename=xrechnung.xml', 'fallback.xml'),
		'xrechnung.xml',
	);
	assert.equal(
		helpers.parseContentDispositionFilename("attachment; filename*=UTF-8''Rechnung%202026.pdf", 'fallback.pdf'),
		'Rechnung 2026.pdf',
	);
	assert.equal(
		helpers.parseContentDispositionFilename('attachment; filename="../../evil.pdf"', 'fallback.pdf'),
		'....evil.pdf',
	);
	assert.equal(helpers.parseContentDispositionFilename(undefined, 'fallback.pdf'), 'fallback.pdf');
});

test('decodeReportHeader parses base64url JSON objects and ignores invalid values', () => {
	const sample = { traffic_light: 'green', errors: 0, format: 'xrechnung-cii' };
	const encoded = Buffer.from(JSON.stringify(sample), 'utf8').toString('base64url');

	assert.deepEqual(helpers.decodeReportHeader(encoded), sample);
	assert.equal(helpers.decodeReportHeader(undefined), null);
	assert.equal(helpers.decodeReportHeader('not-valid-json'), null);
});

test('readHeader and parseIntegerHeader read headers case-insensitively', () => {
	const headers = {
		'X-Request-Id': 'req-123',
		'x-erechnung-errors': ['2'],
		'x-erechnung-warnings': 1,
	};
	assert.equal(helpers.readHeader(headers, 'x-request-id'), 'req-123');
	assert.equal(helpers.parseIntegerHeader(helpers.readHeader(headers, 'X-Erechnung-Errors')), 2);
	assert.equal(helpers.parseIntegerHeader(helpers.readHeader(headers, 'X-Erechnung-Warnings')), 1);
	assert.equal(helpers.parseIntegerHeader(helpers.readHeader(headers, 'X-Missing')), null);
});

test('generateIdempotencyKey produces valid printable ASCII keys', () => {
	const key = helpers.generateIdempotencyKey(0);
	assert.match(key, /^[\x21-\x7e]{1,255}$/);
});
