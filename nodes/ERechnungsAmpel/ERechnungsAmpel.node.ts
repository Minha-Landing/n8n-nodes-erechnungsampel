import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';
import {
	decodeReportHeader,
	detectInvoiceContentType,
	extractApiProblem,
	generateIdempotencyKey,
	normalizeBaseUrl,
	parseBufferBody,
	parseContentDispositionFilename,
	parseConversionId,
	parseIntegerHeader,
	readHeader,
} from './helpers';

interface FullHttpResponse {
	body: unknown;
	headers?: Record<string, unknown>;
	statusCode?: number;
}

export class ERechnungsAmpel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'eRechnungsAmpel',
		name: 'eRechnungsAmpel',
		icon: {
			light: 'file:erechnungsampel.svg',
			dark: 'file:erechnungsampel.dark.svg',
		},
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Validate, visualize, and convert German e-invoices (XRechnung and ZUGFeRD/Factur-X) with the official KoSIT validator',
		defaults: {
			name: 'eRechnungsAmpel',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'eRechnungsAmpelApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Account',
						value: 'account',
					},
					{
						name: 'Conversion',
						value: 'conversion',
					},
					{
						name: 'Invoice',
						value: 'invoice',
					},
				],
				default: 'invoice',
			},

			// Account operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['account'],
					},
				},
				options: [
					{
						name: 'Get Balance',
						value: 'get',
						description: 'Get active plan, remaining credit balance, and operation tariffs without spending credits',
						action: 'Get account plan and credit balance',
					},
				],
				default: 'get',
			},

			// Conversion operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['conversion'],
					},
				},
				options: [
					{
						name: 'Confirm',
						value: 'confirm',
						description: 'Generate a KoSIT-validated XRechnung or ZUGFeRD file from reviewed EN 16931 fields',
						action: 'Confirm fields and generate an invoice',
					},
					{
						name: 'Create',
						value: 'create',
						description: 'Submit a PDF invoice for EN 16931 field extraction',
						action: 'Submit a file for conversion',
					},
					{
						name: 'Delete',
						value: 'delete',
						description: 'Immediately delete a pending conversion and release reserved credits',
						action: 'Delete a pending conversion',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Get conversion status, extracted EN 16931 fields, draft, and warnings',
						action: 'Get conversion status and extracted fields',
					},
				],
				default: 'create',
			},

			// Invoice operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['invoice'],
					},
				},
				options: [
					{
						name: 'Validate',
						value: 'validate',
						description:
							'Validate an XRechnung (XML) or ZUGFeRD/Factur-X (PDF) invoice with the official KoSIT validator',
						action: 'Validate an invoice',
					},
					{
						name: 'Visualize as PDF',
						value: 'visualize',
						description:
							'Render an XRechnung (XML) or ZUGFeRD/Factur-X (PDF) invoice as a readable German PDF with validation headers',
						action: 'Render an invoice as readable PDF',
					},
				],
				default: 'validate',
			},

			// Shared: Binary input property for invoice validate/visualize and conversion create
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['validate', 'visualize'],
					},
				},
				description: 'Name of the binary property containing the XRechnung XML or ZUGFeRD PDF file',
			},
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: {
					show: {
						resource: ['conversion'],
						operation: ['create'],
					},
				},
				description: 'Name of the binary property containing the PDF invoice (max 20 MiB, 10 pages)',
			},

			// Shared: Output binary property for visualize and conversion confirm
			{
				displayName: 'Output Binary Field',
				name: 'outputBinaryProperty',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['visualize'],
					},
				},
				description: 'Name of the binary property where the readable PDF will be stored',
			},
			{
				displayName: 'Output Binary Field',
				name: 'outputBinaryProperty',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: {
					show: {
						resource: ['conversion'],
						operation: ['confirm'],
					},
				},
				description: 'Name of the binary property where the generated XRechnung XML or ZUGFeRD PDF will be stored',
			},

			// Conversion ID for get, confirm, delete
			{
				displayName: 'Conversion ID',
				name: 'conversionId',
				type: 'string',
				default: '',
				required: true,
				placeholder: '0123456789abcdef0123456789abcdef',
				displayOptions: {
					show: {
						resource: ['conversion'],
						operation: ['confirm', 'delete', 'get'],
					},
				},
				description: '32-character hexadecimal ID returned by Conversion: Create',
			},

			// Conversion Confirm fields
			{
				displayName: 'Output Format',
				name: 'outputFormat',
				type: 'options',
				required: true,
				displayOptions: {
					show: {
						resource: ['conversion'],
						operation: ['confirm'],
					},
				},
				options: [
					{
						name: 'XRechnung (CII XML)',
						value: 'xrechnung-cii',
					},
					{
						name: 'XRechnung (UBL XML)',
						value: 'xrechnung-ubl',
					},
					{
						name: 'ZUGFeRD (EN 16931 PDF/A-3)',
						value: 'zugferd-en16931',
					},
					{
						name: 'ZUGFeRD (XRechnung Profile PDF/A-3)',
						value: 'zugferd-xrechnung',
					},
				],
				default: 'zugferd-en16931',
				description: 'Target e-invoice format to generate after KoSIT validation',
			},
			{
				displayName: 'Confirmed Invoice Fields (JSON)',
				name: 'invoiceFields',
				type: 'json',
				default: '={{$json.draft}}',
				required: true,
				displayOptions: {
					show: {
						resource: ['conversion'],
						operation: ['confirm'],
					},
				},
				description:
					'Reviewed EN 16931 invoice object (BT/BG keys from the conversion draft). Only send after human or rule-based review.',
			},

			// Optional fields collection — Invoice: Validate
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: {
					show: {
						resource: ['invoice'],
						operation: ['validate'],
					},
				},
				options: [
					{
						displayName: 'Check EU VAT ID via VIES',
						name: 'checkVies',
						type: 'boolean',
						default: false,
						description:
							'Whether to additionally verify seller and buyer EU VAT IDs live against the European Commission VIES registry',
					},
					{
						displayName: 'Language',
						name: 'language',
						type: 'options',
						options: [
							{
								name: 'English',
								value: 'en',
							},
							{
								name: 'German',
								value: 'de',
							},
						],
						default: 'de',
						description: 'Language for validation rule explanations and error messages (Accept-Language header)',
					},
				],
			},

			// Optional fields collection — Conversion: Create
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: {
					show: {
						resource: ['conversion'],
						operation: ['create'],
					},
				},
				options: [
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description:
							'Unique key (ASCII printable characters) to make retries safe. Leave empty to generate one automatically.',
					},
					{
						displayName: 'Language',
						name: 'language',
						type: 'options',
						options: [
							{
								name: 'English',
								value: 'en',
							},
							{
								name: 'German',
								value: 'de',
							},
						],
						default: 'de',
						description: 'Language for validation rule explanations and error messages (Accept-Language header)',
					},
					{
						displayName: 'Max Wait Time (Seconds)',
						name: 'maxWaitSeconds',
						type: 'number',
						typeOptions: {
							minValue: 5,
							maxValue: 300,
						},
						default: 60,
						description:
							'Maximum time in seconds to wait for PDF field extraction to complete when Wait for Extraction is enabled',
					},
					{
						displayName: 'Wait for Extraction',
						name: 'waitForCompletion',
						type: 'boolean',
						default: true,
						description:
							'Whether to poll until extraction finishes (status ready or failed) instead of returning immediately with status processing',
					},
				],
			},

			// Optional fields collection — Account: Get, Invoice: Visualize, Conversion: Get & Confirm
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: {
					show: {
						resource: ['account', 'conversion', 'invoice'],
						operation: ['confirm', 'get', 'visualize'],
					},
				},
				options: [
					{
						displayName: 'Language',
						name: 'language',
						type: 'options',
						options: [
							{
								name: 'English',
								value: 'en',
							},
							{
								name: 'German',
								value: 'de',
							},
						],
						default: 'de',
						description: 'Language for validation rule explanations and error messages (Accept-Language header)',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = await this.getCredentials('eRechnungsAmpelApi');
		const baseUrl = normalizeBaseUrl(String(credentials.baseUrl ?? ''));

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource === 'account' && operation === 'get') {
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const language = (options.language as string) || 'de';
					const response = (await this.helpers.httpRequestWithAuthentication.call(
						this,
						'eRechnungsAmpelApi',
						{
							method: 'GET',
							url: `${baseUrl}/v1/account`,
							headers: {
								'Accept-Language': language,
							},
							json: true,
							returnFullResponse: true,
						},
					)) as FullHttpResponse;

					const payload = (response.body ?? {}) as IDataObject;
					const requestId = readHeader(response.headers, 'x-request-id');
					returnData.push({
						json: requestId ? { ...payload, requestId } : payload,
						pairedItem: { item: i },
					});
					continue;
				}

				if (resource === 'invoice' && operation === 'validate') {
					const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i) as string;
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const checkVies = Boolean(options.checkVies);
					const language = (options.language as string) || 'de';
					const binaryMeta = this.helpers.assertBinaryData(i, binaryPropertyName);
					const fileBuffer = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
					const contentType = detectInvoiceContentType(
						fileBuffer,
						binaryMeta.mimeType,
						binaryMeta.fileName,
					);

					const headers: Record<string, string> = {
						'Accept-Language': language,
						'Content-Type': contentType,
					};
					let validateUrl = `${baseUrl}/v1/validate`;
					if (checkVies) {
						validateUrl += '?check_vies=true';
						headers['X-Erechnung-Check-Vies'] = '1';
					}

					const requestOptions: IHttpRequestOptions = {
						method: 'POST',
						url: validateUrl,
						headers,
						body: fileBuffer,
						json: false,
						returnFullResponse: true,
					};

					const response = (await this.helpers.httpRequestWithAuthentication.call(
						this,
						'eRechnungsAmpelApi',
						requestOptions,
					)) as FullHttpResponse;

					const parsed =
						typeof response.body === 'string'
							? (JSON.parse(response.body) as IDataObject)
							: ((response.body ?? {}) as IDataObject);
					const requestId = readHeader(response.headers, 'x-request-id');
					returnData.push({
						json: requestId ? { ...parsed, requestId } : parsed,
						pairedItem: { item: i },
					});
					continue;
				}

				if (resource === 'invoice' && operation === 'visualize') {
					const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i) as string;
					const outputBinaryProperty = this.getNodeParameter('outputBinaryProperty', i) as string;
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const language = (options.language as string) || 'de';
					const binaryMeta = this.helpers.assertBinaryData(i, binaryPropertyName);
					const fileBuffer = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
					const contentType = detectInvoiceContentType(
						fileBuffer,
						binaryMeta.mimeType,
						binaryMeta.fileName,
					);

					const response = (await this.helpers.httpRequestWithAuthentication.call(
						this,
						'eRechnungsAmpelApi',
						{
							method: 'POST',
							url: `${baseUrl}/v1/visualize`,
							headers: {
								'Accept-Language': language,
								'Content-Type': contentType,
							},
							body: fileBuffer,
							encoding: 'arraybuffer',
							json: false,
							returnFullResponse: true,
						},
					)) as FullHttpResponse;

					const pdfBuffer = parseBufferBody(response.body);
					const fileName = parseContentDispositionFilename(
						readHeader(response.headers, 'content-disposition'),
						'rechnung.pdf',
					);
					const preparedBinary = await this.helpers.prepareBinaryData(
						pdfBuffer,
						fileName,
						'application/pdf',
					);

					const json: IDataObject = {
						trafficLight: readHeader(response.headers, 'x-erechnung-traffic-light') ?? null,
						format: readHeader(response.headers, 'x-erechnung-format') ?? null,
						profile: readHeader(response.headers, 'x-erechnung-profile') ?? null,
						errors: parseIntegerHeader(readHeader(response.headers, 'x-erechnung-errors')),
						warnings: parseIntegerHeader(readHeader(response.headers, 'x-erechnung-warnings')),
						fileName,
						requestId: readHeader(response.headers, 'x-request-id') ?? null,
					};

					returnData.push({
						json,
						binary: {
							[outputBinaryProperty]: preparedBinary,
						},
						pairedItem: { item: i },
					});
					continue;
				}

				if (resource === 'conversion' && operation === 'create') {
					const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i) as string;
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const language = (options.language as string) || 'de';
					const rawIdempotencyKey =
						typeof options.idempotencyKey === 'string' ? options.idempotencyKey.trim() : '';
					const waitForCompletion =
						options.waitForCompletion === undefined ? true : Boolean(options.waitForCompletion);
					const maxWaitSeconds = waitForCompletion
						? typeof options.maxWaitSeconds === 'number'
							? options.maxWaitSeconds
							: 60
						: 0;

					this.helpers.assertBinaryData(i, binaryPropertyName);
					const pdfBuffer = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
					const idempotencyKey = rawIdempotencyKey || generateIdempotencyKey(i);

					const createResponse = (await this.helpers.httpRequestWithAuthentication.call(
						this,
						'eRechnungsAmpelApi',
						{
							method: 'POST',
							url: `${baseUrl}/v1/conversions`,
							headers: {
								'Accept-Language': language,
								'Content-Type': 'application/pdf',
								'Idempotency-Key': idempotencyKey,
							},
							body: pdfBuffer,
							json: false,
							returnFullResponse: true,
						},
					)) as FullHttpResponse;

					let conversion =
						typeof createResponse.body === 'string'
							? (JSON.parse(createResponse.body) as IDataObject)
							: ((createResponse.body ?? {}) as IDataObject);
					let requestId = readHeader(createResponse.headers, 'x-request-id');

					if (waitForCompletion && conversion.status === 'processing' && typeof conversion.id === 'string') {
						const deadline = Date.now() + maxWaitSeconds * 1000;
						const conversionId = conversion.id;
						while (conversion.status === 'processing' && Date.now() < deadline) {
							await sleep(2000);
							const pollResponse = (await this.helpers.httpRequestWithAuthentication.call(
								this,
								'eRechnungsAmpelApi',
								{
									method: 'GET',
									url: `${baseUrl}/v1/conversions/${encodeURIComponent(conversionId)}`,
									headers: {
										'Accept-Language': language,
									},
									json: true,
									returnFullResponse: true,
								},
							)) as FullHttpResponse;
							conversion = (pollResponse.body ?? {}) as IDataObject;
							requestId = readHeader(pollResponse.headers, 'x-request-id') ?? requestId;
						}
					}

					returnData.push({
						json: requestId ? { ...conversion, idempotencyKey, requestId } : { ...conversion, idempotencyKey },
						pairedItem: { item: i },
					});
					continue;
				}

				if (resource === 'conversion' && operation === 'get') {
					const conversionId = parseConversionId(this.getNodeParameter('conversionId', i) as string);
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const language = (options.language as string) || 'de';
					if (!conversionId) {
						throw new NodeOperationError(this.getNode(), 'Conversion ID is required.', { itemIndex: i });
					}

					const response = (await this.helpers.httpRequestWithAuthentication.call(
						this,
						'eRechnungsAmpelApi',
						{
							method: 'GET',
							url: `${baseUrl}/v1/conversions/${encodeURIComponent(conversionId)}`,
							headers: {
								'Accept-Language': language,
							},
							json: true,
							returnFullResponse: true,
						},
					)) as FullHttpResponse;

					const payload = (response.body ?? {}) as IDataObject;
					const requestId = readHeader(response.headers, 'x-request-id');
					returnData.push({
						json: requestId ? { ...payload, requestId } : payload,
						pairedItem: { item: i },
					});
					continue;
				}

				if (resource === 'conversion' && operation === 'confirm') {
					const conversionId = parseConversionId(this.getNodeParameter('conversionId', i) as string);
					const outputFormat = this.getNodeParameter('outputFormat', i) as string;
					const outputBinaryProperty = this.getNodeParameter('outputBinaryProperty', i) as string;
					const rawInvoiceFields = this.getNodeParameter('invoiceFields', i);
					const options = this.getNodeParameter('options', i, {}) as IDataObject;
					const language = (options.language as string) || 'de';

					if (!conversionId) {
						throw new NodeOperationError(this.getNode(), 'Conversion ID is required.', { itemIndex: i });
					}

					let invoice: IDataObject;
					if (typeof rawInvoiceFields === 'string') {
						let parsed: unknown;
						try {
							parsed = JSON.parse(rawInvoiceFields);
						} catch {
							throw new NodeOperationError(
								this.getNode(),
								'Confirmed Invoice Fields must be a valid JSON object.',
								{ itemIndex: i },
							);
						}
						if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
							throw new NodeOperationError(
								this.getNode(),
								'Confirmed Invoice Fields must be a valid JSON object.',
								{ itemIndex: i },
							);
						}
						invoice = parsed as IDataObject;
					} else if (rawInvoiceFields && typeof rawInvoiceFields === 'object' && !Array.isArray(rawInvoiceFields)) {
						invoice = rawInvoiceFields as IDataObject;
					} else {
						throw new NodeOperationError(
							this.getNode(),
							'Confirmed Invoice Fields must be a JSON object.',
							{ itemIndex: i },
						);
					}

					const response = (await this.helpers.httpRequestWithAuthentication.call(
						this,
						'eRechnungsAmpelApi',
						{
							method: 'POST',
							url: `${baseUrl}/v1/conversions/${encodeURIComponent(conversionId)}/confirm`,
							headers: {
								'Accept-Language': language,
								'Content-Type': 'application/json',
							},
							body: JSON.stringify({
								format: outputFormat,
								invoice,
							}),
							encoding: 'arraybuffer',
							json: false,
							returnFullResponse: true,
						},
					)) as FullHttpResponse;

					const outputBuffer = parseBufferBody(response.body);
					const isPdf = outputFormat.startsWith('zugferd');
					const defaultMime = isPdf ? 'application/pdf' : 'application/xml';
					const defaultName = isPdf ? 'e-rechnung.pdf' : 'xrechnung.xml';
					const responseContentType =
						readHeader(response.headers, 'content-type')?.split(';')[0].trim() || defaultMime;
					const fileName = parseContentDispositionFilename(
						readHeader(response.headers, 'content-disposition'),
						defaultName,
					);
					const preparedBinary = await this.helpers.prepareBinaryData(
						outputBuffer,
						fileName,
						responseContentType,
					);

					const json: IDataObject = {
						conversionId,
						format: outputFormat,
						trafficLight: readHeader(response.headers, 'x-erechnung-traffic-light') ?? null,
						fileName,
						report: decodeReportHeader(readHeader(response.headers, 'x-erechnung-report')),
						requestId: readHeader(response.headers, 'x-request-id') ?? null,
					};

					returnData.push({
						json,
						binary: {
							[outputBinaryProperty]: preparedBinary,
						},
						pairedItem: { item: i },
					});
					continue;
				}

				if (resource === 'conversion' && operation === 'delete') {
					const conversionId = parseConversionId(this.getNodeParameter('conversionId', i) as string);
					if (!conversionId) {
						throw new NodeOperationError(this.getNode(), 'Conversion ID is required.', { itemIndex: i });
					}

					const response = (await this.helpers.httpRequestWithAuthentication.call(
						this,
						'eRechnungsAmpelApi',
						{
							method: 'DELETE',
							url: `${baseUrl}/v1/conversions/${encodeURIComponent(conversionId)}`,
							json: false,
							returnFullResponse: true,
						},
					)) as FullHttpResponse;

					returnData.push({
						json: {
							deleted: true,
							conversionId,
							requestId: readHeader(response.headers, 'x-request-id') ?? null,
						},
						pairedItem: { item: i },
					});
					continue;
				}

				throw new NodeOperationError(
					this.getNode(),
					`Unsupported resource/operation: ${resource}/${operation}`,
					{ itemIndex: i },
				);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: extractApiProblem(error),
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				}
				const problem = extractApiProblem(error);
				const options: { itemIndex: number; message?: string; description?: string } = { itemIndex: i };
				if (problem.detail) {
					options.message = problem.code ? `${problem.code}: ${problem.detail}` : problem.detail;
				}
				if (problem.requestId) {
					options.description = `Request ID: ${problem.requestId}`;
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, options);
			}
		}

		return [returnData];
	}
}
