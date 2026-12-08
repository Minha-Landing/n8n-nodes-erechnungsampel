import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { ERechnungsAmpel } = require('../dist/nodes/ERechnungsAmpel/ERechnungsAmpel.node.js');
const { ERechnungsAmpelApi } = require('../dist/credentials/ERechnungsAmpelApi.credentials.js');

function createMockContext({
	items = [{ json: {} }],
	params = {},
	binary = {},
	credentials = { apiKey: 'era_live_test_key', baseUrl: 'https://api.erechnungsampel.de/' },
	continueOnFail = false,
	httpHandler,
}) {
	const calls = [];
	const node = { name: 'eRechnungsAmpel', type: 'n8n-nodes-erechnungsampel.eRechnungsAmpel', typeVersion: 1 };

	const ctx = {
		getInputData: () => items,
		getCredentials: async () => credentials,
		getNode: () => node,
		continueOnFail: () => continueOnFail,
		getNodeParameter: (name, _itemIndex, fallback) => {
			if (Object.prototype.hasOwnProperty.call(params, name)) {
				return params[name];
			}
			return fallback;
		},
		helpers: {
			assertBinaryData: (_itemIndex, propertyName) => {
				const entry = binary[propertyName];
				if (!entry) {
					throw new Error(`Missing binary property ${propertyName}`);
				}
				return entry.meta;
			},
			getBinaryDataBuffer: async (_itemIndex, propertyName) => binary[propertyName].buffer,
			prepareBinaryData: async (buffer, fileName, mimeType) => ({
				data: buffer.toString('base64'),
				fileName,
				mimeType,
			}),
			httpRequestWithAuthentication: async function (_credName, options) {
				calls.push(options);
				return httpHandler(options, calls.length);
			},
		},
	};

	return { ctx, calls };
}

test('credential definition configures Bearer auth and GET /v1/account test request', () => {
	const cred = new ERechnungsAmpelApi();
	assert.equal(cred.name, 'eRechnungsAmpelApi');
	assert.equal(cred.authenticate.properties.headers.Authorization, '=Bearer {{$credentials.apiKey}}');
	assert.equal(cred.test.request.url, '/v1/account');
	assert.equal(cred.test.request.method, 'GET');
});

test('optional parameters live inside Options collections with no unrequired top-level fields', () => {
	const node = new ERechnungsAmpel();
	const topLevelNames = node.description.properties.map((prop) => prop.name);
	assert.equal(topLevelNames.includes('checkVies'), false);
	assert.equal(topLevelNames.includes('idempotencyKey'), false);
	assert.equal(topLevelNames.includes('language'), false);
	assert.equal(topLevelNames.includes('waitForCompletion'), false);
	assert.equal(topLevelNames.includes('maxWaitSeconds'), false);

	const collections = node.description.properties.filter(
		(prop) => prop.name === 'options' && prop.type === 'collection',
	);
	assert.equal(collections.length, 3);

	const validateCollection = collections.find((c) => c.displayOptions?.show?.operation?.includes('validate'));
	assert.deepEqual(
		validateCollection.options.map((o) => o.name),
		['checkVies', 'language'],
	);

	const createCollection = collections.find((c) => c.displayOptions?.show?.operation?.includes('create'));
	assert.deepEqual(
		createCollection.options.map((o) => o.name),
		['idempotencyKey', 'language', 'maxWaitSeconds', 'waitForCompletion'],
	);

	const sharedCollection = collections.find((c) => c.displayOptions?.show?.operation?.includes('visualize'));
	assert.deepEqual(
		sharedCollection.options.map((o) => o.name),
		['language'],
	);
});

test('account:get retrieves plan, credits, and tariffs without spending credits', async () => {
	const node = new ERechnungsAmpel();
	const { ctx, calls } = createMockContext({
		params: { resource: 'account', operation: 'get', options: { language: 'en' } },
		httpHandler: async () => ({
			statusCode: 200,
			headers: { 'x-request-id': 'req-acc-1' },
			body: { plan: 'pro', credits: 1450, tariffs: { validate: 1, visualize: 1, convert: 10 } },
		}),
	});

	const [output] = await node.execute.call(ctx);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].method, 'GET');
	assert.equal(calls[0].url, 'https://api.erechnungsampel.de/v1/account');
	assert.equal(calls[0].headers['Accept-Language'], 'en');
	assert.deepEqual(output[0].json, {
		plan: 'pro',
		credits: 1450,
		tariffs: { validate: 1, visualize: 1, convert: 10 },
		requestId: 'req-acc-1',
	});
});

test('invoice:validate sends raw XML bytes and parses validation report JSON', async () => {
	const node = new ERechnungsAmpel();
	const xmlBuffer = Buffer.from('<?xml version="1.0"?><CrossIndustryInvoice/>');
	const { ctx, calls } = createMockContext({
		params: { resource: 'invoice', operation: 'validate', binaryPropertyName: 'invoice' },
		binary: {
			invoice: {
				meta: { mimeType: 'application/xml', fileName: 're-2026.xml' },
				buffer: xmlBuffer,
			},
		},
		httpHandler: async () => ({
			statusCode: 200,
			headers: { 'X-Request-Id': 'req-val-1' },
			body: JSON.stringify({ traffic_light: 'green', valid: true, errors: 0, warnings: 0, violations: [] }),
		}),
	});

	const [output] = await node.execute.call(ctx);
	assert.equal(calls[0].method, 'POST');
	assert.equal(calls[0].url, 'https://api.erechnungsampel.de/v1/validate');
	assert.equal(calls[0].headers['Accept-Language'], 'de');
	assert.equal(calls[0].headers['Content-Type'], 'application/xml');
	assert.equal(Buffer.compare(calls[0].body, xmlBuffer), 0);
	assert.equal(output[0].json.traffic_light, 'green');
	assert.equal(output[0].json.requestId, 'req-val-1');
});

test('invoice:validate sends check_vies query & header when Check EU VAT ID via VIES is enabled', async () => {
	const node = new ERechnungsAmpel();
	const xmlBuffer = Buffer.from('<?xml version="1.0"?><CrossIndustryInvoice/>');
	const { ctx, calls } = createMockContext({
		params: {
			resource: 'invoice',
			operation: 'validate',
			binaryPropertyName: 'invoice',
			options: {
				checkVies: true,
				language: 'en',
			},
		},
		binary: {
			invoice: {
				meta: { mimeType: 'application/xml', fileName: 're-2026.xml' },
				buffer: xmlBuffer,
			},
		},
		httpHandler: async () => ({
			statusCode: 200,
			headers: { 'X-Request-Id': 'req-vies-1' },
			body: JSON.stringify({
				traffic_light: 'green',
				valid: true,
				errors: 0,
				warnings: 0,
				violations: [],
				checks: {
					iban: { iban: 'DE02120300000000202051', status: 'valid' },
					vat_ids: [{ role: 'seller', vat_id: 'DE123456789', status: 'valid' }],
				},
			}),
		}),
	});

	const [output] = await node.execute.call(ctx);
	assert.equal(calls[0].url, 'https://api.erechnungsampel.de/v1/validate?check_vies=true');
	assert.equal(calls[0].headers['Accept-Language'], 'en');
	assert.equal(calls[0].headers['X-Erechnung-Check-Vies'], '1');
	assert.equal(output[0].json.checks.iban.status, 'valid');
	assert.equal(output[0].json.checks.vat_ids[0].status, 'valid');
});

test('invoice:visualize returns readable PDF binary and parsed X-Erechnung-* headers', async () => {
	const node = new ERechnungsAmpel();
	const pdfIn = Buffer.from('%PDF-1.7 ZUGFeRD');
	const pdfOut = Buffer.from('%PDF-1.4 Rendered');
	const { ctx, calls } = createMockContext({
		params: {
			resource: 'invoice',
			operation: 'visualize',
			binaryPropertyName: 'data',
			outputBinaryProperty: 'readablePdf',
			options: { language: 'de' },
		},
		binary: {
			data: {
				meta: { mimeType: 'application/pdf', fileName: 'zugferd.pdf' },
				buffer: pdfIn,
			},
		},
		httpHandler: async () => ({
			statusCode: 200,
			headers: {
				'content-disposition': 'attachment; filename="rechnung.pdf"',
				'x-erechnung-traffic-light': 'yellow',
				'x-erechnung-format': 'zugferd',
				'x-erechnung-profile': 'EN16931',
				'x-erechnung-errors': '0',
				'x-erechnung-warnings': '1',
				'x-request-id': 'req-vis-1',
			},
			body: pdfOut,
		}),
	});

	const [output] = await node.execute.call(ctx);
	assert.equal(calls[0].url, 'https://api.erechnungsampel.de/v1/visualize');
	assert.equal(calls[0].encoding, 'arraybuffer');
	assert.deepEqual(output[0].json, {
		trafficLight: 'yellow',
		format: 'zugferd',
		profile: 'EN16931',
		errors: 0,
		warnings: 1,
		fileName: 'rechnung.pdf',
		requestId: 'req-vis-1',
	});
	assert.equal(output[0].binary.readablePdf.fileName, 'rechnung.pdf');
	assert.equal(output[0].binary.readablePdf.mimeType, 'application/pdf');
	assert.equal(Buffer.from(output[0].binary.readablePdf.data, 'base64').toString(), '%PDF-1.4 Rendered');
});

test('conversion:create submits raw PDF with Idempotency-Key and returns immediately when waitForCompletion=false', async () => {
	const node = new ERechnungsAmpel();
	const pdfBuffer = Buffer.from('%PDF-1.7 Invoice');
	const { ctx, calls } = createMockContext({
		params: {
			resource: 'conversion',
			operation: 'create',
			binaryPropertyName: 'data',
			options: {
				idempotencyKey: 'job-001',
				language: 'de',
				waitForCompletion: false,
			},
		},
		binary: {
			data: {
				meta: { mimeType: 'application/pdf', fileName: 'scan.pdf' },
				buffer: pdfBuffer,
			},
		},
		httpHandler: async () => ({
			statusCode: 202,
			headers: { 'x-request-id': 'req-conv-1' },
			body: JSON.stringify({ id: '0123456789abcdef0123456789abcdef', status: 'processing', needsReview: true }),
		}),
	});

	const [output] = await node.execute.call(ctx);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, 'https://api.erechnungsampel.de/v1/conversions');
	assert.equal(calls[0].headers['Content-Type'], 'application/pdf');
	assert.equal(calls[0].headers['Idempotency-Key'], 'job-001');
	assert.equal(output[0].json.status, 'processing');
	assert.equal(output[0].json.idempotencyKey, 'job-001');
});

test('conversion:confirm posts confirmed JSON, decodes X-Erechnung-Report, and outputs binary file', async () => {
	const node = new ERechnungsAmpel();
	const report = { traffic_light: 'green', errors: 0, warnings: 0 };
	const encodedReport = Buffer.from(JSON.stringify(report), 'utf8').toString('base64url');
	const xmlOut = Buffer.from('<Invoice/>');

	const { ctx, calls } = createMockContext({
		params: {
			resource: 'conversion',
			operation: 'confirm',
			conversionId: '0123456789abcdef0123456789abcdef',
			outputFormat: 'xrechnung-cii',
			outputBinaryProperty: 'einvoice',
			invoiceFields: JSON.stringify({ 'BT-1': 'RE-2026-01' }),
			options: { language: 'en' },
		},
		httpHandler: async () => ({
			statusCode: 200,
			headers: {
				'content-type': 'application/xml',
				'content-disposition': 'attachment; filename="RE-2026-01.xml"',
				'x-erechnung-traffic-light': 'green',
				'x-erechnung-report': encodedReport,
				'x-request-id': 'req-conf-1',
			},
			body: xmlOut,
		}),
	});

	const [output] = await node.execute.call(ctx);
	assert.equal(calls[0].url, 'https://api.erechnungsampel.de/v1/conversions/0123456789abcdef0123456789abcdef/confirm');
	assert.equal(calls[0].headers['Accept-Language'], 'en');
	assert.deepEqual(JSON.parse(calls[0].body), {
		format: 'xrechnung-cii',
		invoice: { 'BT-1': 'RE-2026-01' },
	});
	assert.deepEqual(output[0].json.report, report);
	assert.equal(output[0].json.trafficLight, 'green');
	assert.equal(output[0].binary.einvoice.fileName, 'RE-2026-01.xml');
	assert.equal(output[0].binary.einvoice.mimeType, 'application/xml');
});

test('conversion:delete removes conversion and respects continueOnFail on errors', async () => {
	const node = new ERechnungsAmpel();
	const { ctx, calls } = createMockContext({
		params: {
			resource: 'conversion',
			operation: 'delete',
			conversionId: '0123456789abcdef0123456789abcdef',
		},
		httpHandler: async () => ({
			statusCode: 204,
			headers: { 'x-request-id': 'req-del-1' },
			body: '',
		}),
	});

	const [output] = await node.execute.call(ctx);
	assert.equal(calls[0].method, 'DELETE');
	assert.deepEqual(output[0].json, {
		deleted: true,
		conversionId: '0123456789abcdef0123456789abcdef',
		requestId: 'req-del-1',
	});

	const failRun = createMockContext({
		params: {
			resource: 'conversion',
			operation: 'confirm',
			conversionId: '0123456789abcdef0123456789abcdef',
			outputFormat: 'xrechnung-cii',
			outputBinaryProperty: 'data',
			invoiceFields: '{bad json',
		},
		continueOnFail: true,
		httpHandler: async () => ({ statusCode: 200, body: '' }),
	});
	const [failedOutput] = await node.execute.call(failRun.ctx);
	assert.match(failedOutput[0].json.error, /valid JSON object/i);
});

test('invoice:visualize extracts structured RFC 9457 402 problem from ArrayBuffer on continueOnFail', async () => {
	const node = new ERechnungsAmpel();
	const problemBuf = Buffer.from(
		JSON.stringify({
			code: 'insufficient_credits',
			detail: 'Nicht genug Guthaben.',
			request_id: 'req-viz-402',
		}),
		'utf8',
	);
	const ab = problemBuf.buffer.slice(problemBuf.byteOffset, problemBuf.byteOffset + problemBuf.byteLength);

	const { ctx } = createMockContext({
		params: {
			resource: 'invoice',
			operation: 'visualize',
			binaryPropertyName: 'data',
			outputBinaryProperty: 'pdf',
			options: { language: 'de' },
		},
		binary: {
			data: {
				meta: {
					mimeType: 'application/xml',
					fileName: 'rechnung.xml',
				},
				buffer: Buffer.from('<Invoice/>'),
			},
		},
		continueOnFail: true,
		httpHandler: async () => {
			const err = new Error('Request failed with status code 402');
			err.response = { status: 402, data: ab };
			throw err;
		},
	});

	const [output] = await node.execute.call(ctx);
	assert.deepEqual(output[0].json, {
		error: 'Nicht genug Guthaben.',
		statusCode: 402,
		code: 'insufficient_credits',
		detail: 'Nicht genug Guthaben.',
		requestId: 'req-viz-402',
	});
});
