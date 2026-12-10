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

const API_BASE = 'https://api.hresyurii.com';
const USER_AGENT = 'n8n-nodes-hres/0.1.0';
// A v2 job normally ends in a few seconds; HRES answers every wait within 60 s and a busy queue can add minutes.
const JOB_TIMEOUT_MS = 10 * 60 * 1000;

interface ImageSource {
	url?: string;
	data?: Buffer;
	fileName?: string;
	mimeType?: string;
}

interface Produced {
	data: Buffer;
	mimeType: string;
	fileName: string;
	json: IDataObject;
}

interface RawResponse {
	statusCode: number;
	headers: IDataObject;
	body: Buffer | ArrayBuffer | string;
}

function toBuffer(body: Buffer | ArrayBuffer | string | undefined): Buffer {
	if (body === undefined || body === null) return Buffer.alloc(0);
	if (Buffer.isBuffer(body)) return body;
	if (typeof body === 'string') return Buffer.from(body, 'utf8');
	return Buffer.from(new Uint8Array(body));
}

function header(headers: IDataObject, name: string): string {
	const wanted = name.toLowerCase();
	for (const key of Object.keys(headers ?? {})) {
		if (key.toLowerCase() === wanted) return String(headers[key]);
	}
	return '';
}

function toNumber(value: string): number | undefined {
	const n = Number(value);
	return value !== '' && Number.isFinite(n) ? n : undefined;
}

/** The API's error answer as one readable line (remove.bg-style `errors[]` or v2 `error`). */
function describeError(statusCode: number, body: Buffer): { message: string; json: JsonObject } {
	const text = body.toString('utf8');
	try {
		const parsed = JSON.parse(text) as JsonObject;
		const list = (parsed.errors as JsonObject[] | undefined) ?? [];
		const first = (list[0] ?? (parsed.error as JsonObject | undefined)) as JsonObject | undefined;
		if (first) {
			const code = first.code ? `${String(first.code)}: ` : '';
			const title = first.title ? String(first.title) : 'HRES API error';
			const detail = first.detail ? ` (${String(first.detail)})` : '';
			return { message: `${code}${title}${detail}`, json: parsed };
		}
		return { message: `HRES API answered ${statusCode}`, json: parsed };
	} catch {
		return {
			message: `HRES API answered ${statusCode}`,
			json: { statusCode, body: text.slice(0, 500) },
		};
	}
}

/** multipart/form-data built by hand: no runtime dependencies. */
function multipart(fields: Array<[string, string]>, file?: ImageSource): { body: Buffer; contentType: string } {
	const boundary = `----hres${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
	const chunks: Buffer[] = [];
	for (const [name, value] of fields) {
		chunks.push(
			Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8'),
		);
	}
	if (file?.data) {
		const safeName = (file.fileName || 'image').replace(/["\r\n\\]/g, '_');
		chunks.push(
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="image_file"; filename="${safeName}"\r\n` +
					`Content-Type: ${file.mimeType || 'application/octet-stream'}\r\n\r\n`,
				'utf8',
			),
		);
		chunks.push(file.data);
		chunks.push(Buffer.from('\r\n', 'utf8'));
	}
	chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
	return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

function baseName(source: ImageSource): string {
	let name = source.fileName || '';
	if (!name && source.url) {
		try {
			name = new URL(source.url).pathname.split('/').pop() || '';
		} catch {
			name = '';
		}
	}
	name = name.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80);
	return name || 'image';
}

function extensionOf(mimeType: string): string {
	if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg';
	if (mimeType.includes('webp')) return 'webp';
	if (mimeType.includes('zip')) return 'zip';
	return 'png';
}

async function readSource(this: IExecuteFunctions, itemIndex: number): Promise<ImageSource> {
	const inputType = this.getNodeParameter('inputType', itemIndex) as string;
	if (inputType === 'url') {
		const url = String(this.getNodeParameter('imageUrl', itemIndex, '')).trim();
		if (!/^https?:\/\//i.test(url)) {
			throw new NodeOperationError(this.getNode(), 'The image URL must start with http:// or https://', {
				itemIndex,
			});
		}
		return { url };
	}
	const property = this.getNodeParameter('binaryPropertyName', itemIndex) as string;
	const binary = this.helpers.assertBinaryData(itemIndex, property);
	const data = await this.helpers.getBinaryDataBuffer(itemIndex, property);
	return {
		data,
		fileName: binary.fileName || `image.${binary.fileExtension || 'jpg'}`,
		mimeType: binary.mimeType || 'application/octet-stream',
	};
}

async function send(
	this: IExecuteFunctions,
	options: IHttpRequestOptions,
): Promise<RawResponse> {
	const request: IHttpRequestOptions = {
		...options,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		encoding: 'arraybuffer',
		timeout: options.timeout ?? 120000,
		headers: { 'User-Agent': USER_AGENT, ...(options.headers ?? {}) },
	};
	return (await this.helpers.httpRequestWithAuthentication.call(this, 'hresApi', request)) as RawResponse;
}

async function sendJson(
	this: IExecuteFunctions,
	itemIndex: number,
	options: IHttpRequestOptions,
): Promise<IDataObject> {
	const response = await send.call(this, {
		...options,
		headers: { Accept: 'application/json', ...(options.headers ?? {}) },
	});
	const body = toBuffer(response.body);
	if (response.statusCode < 200 || response.statusCode >= 300) {
		const error = describeError(response.statusCode, body);
		throw new NodeApiError(this.getNode(), error.json, {
			message: error.message,
			httpCode: String(response.statusCode),
			itemIndex,
		});
	}
	return JSON.parse(body.toString('utf8')) as IDataObject;
}

async function removeBackground(
	this: IExecuteFunctions,
	itemIndex: number,
	source: ImageSource,
): Promise<Produced> {
	const size = this.getNodeParameter('size', itemIndex, 'auto') as string;
	const format = this.getNodeParameter('format', itemIndex, 'png') as string;
	const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
	const fields: Array<[string, string]> = [
		['size', size],
		['format', format],
	];
	if (options.crop === true) fields.push(['crop', 'true']);
	if (options.cropMargin) fields.push(['crop_margin', String(options.cropMargin)]);
	if (options.bgColor) fields.push(['bg_color', String(options.bgColor).trim().replace(/^#/, '')]);
	if (options.type) fields.push(['type', String(options.type)]);
	if (source.url) fields.push(['image_url', source.url]);
	const form = multipart(fields, source);

	const response = await send.call(this, {
		method: 'POST',
		url: `${API_BASE}/v1.0/removebg`,
		body: form.body,
		headers: { 'Content-Type': form.contentType, Accept: 'image/*' },
	});
	const body = toBuffer(response.body);
	if (response.statusCode !== 200) {
		const error = describeError(response.statusCode, body);
		throw new NodeApiError(this.getNode(), error.json, {
			message: error.message,
			httpCode: String(response.statusCode),
			itemIndex,
		});
	}
	const mimeType = (header(response.headers, 'content-type') || 'image/png').split(';')[0].trim();
	return {
		data: body,
		mimeType,
		fileName: `${baseName(source)}-no-bg.${extensionOf(mimeType)}`,
		json: {
			operation: 'removeBackground',
			width: toNumber(header(response.headers, 'x-width')),
			height: toNumber(header(response.headers, 'x-height')),
			type: header(response.headers, 'x-type') || undefined,
			creditsCharged: toNumber(header(response.headers, 'x-credits-charged')),
			mimeType,
			bytes: body.length,
		},
	};
}

async function whiteBackground(
	this: IExecuteFunctions,
	itemIndex: number,
	source: ImageSource,
): Promise<Produced> {
	const fields: Array<[string, string]> = [['op', 'white_background']];
	if (source.url) fields.push(['image_url', source.url]);
	const form = multipart(fields, source);

	let job = await sendJson.call(this, itemIndex, {
		method: 'POST',
		url: `${API_BASE}/v2/jobs`,
		qs: { wait: 55 },
		body: form.body,
		headers: { 'Content-Type': form.contentType },
		timeout: 90000,
	});
	const started = Date.now();
	while (job.status === 'queued' || job.status === 'running') {
		if (Date.now() - started > JOB_TIMEOUT_MS) {
			throw new NodeOperationError(
				this.getNode(),
				`HRES job ${String(job.id)} is still ${String(job.status)} after 10 minutes. Its result will be at GET /v2/jobs/${String(job.id)}.`,
				{ itemIndex },
			);
		}
		await sleep(500);
		job = await sendJson.call(this, itemIndex, {
			method: 'GET',
			url: `${API_BASE}/v2/jobs/${encodeURIComponent(String(job.id))}`,
			qs: { wait: 55 },
			timeout: 90000,
		});
	}
	if (job.status !== 'succeeded') {
		const error = (job.error as IDataObject | undefined) ?? {};
		throw new NodeApiError(this.getNode(), job as JsonObject, {
			message: `HRES job ${String(job.status)}: ${String(error.title ?? error.code ?? 'no result')}${
				error.detail ? ` (${String(error.detail)})` : ''
			}`,
			description: 'Nothing is charged for a job that did not succeed.',
			itemIndex,
		});
	}
	const result = ((job.results as IDataObject[] | undefined) ?? [])[0];
	if (!result?.url) {
		throw new NodeOperationError(this.getNode(), `HRES job ${String(job.id)} has no result file`, { itemIndex });
	}
	const file = await send.call(this, { method: 'GET', url: String(result.url), timeout: 120000 });
	const data = toBuffer(file.body);
	if (file.statusCode !== 200) {
		const error = describeError(file.statusCode, data);
		throw new NodeApiError(this.getNode(), error.json, {
			message: `Could not download the result: ${error.message}`,
			httpCode: String(file.statusCode),
			itemIndex,
		});
	}
	const mimeType = String(result.content_type || header(file.headers, 'content-type') || 'image/jpeg')
		.split(';')[0]
		.trim();
	const credits = (job.credits as IDataObject | undefined) ?? {};
	return {
		data,
		mimeType,
		fileName: `${baseName(source)}-white.${extensionOf(mimeType)}`,
		json: {
			operation: 'whiteBackground',
			jobId: job.id,
			width: result.width,
			height: result.height,
			creditsCharged: credits.charged,
			freeTestPhoto: credits.free,
			mimeType,
			bytes: data.length,
			resultUrl: result.url,
			resultExpiresAt: job.results_expire_at,
		},
	};
}

export class Hres implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'HRES',
		name: 'hres',
		icon: { light: 'file:hres.svg', dark: 'file:hres.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] === "whiteBackground" ? "White background" : $parameter["operation"] === "getAccount" ? "Get credits" : "Remove background"}}',
		description:
			'Remove the background of a photo or put a product on pure white with the HRES API (a remove.bg API replacement)',
		defaults: {
			name: 'HRES',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'hresApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Remove Background',
						value: 'removeBackground',
						description: 'Cut out the subject: transparent PNG, or a colour of your choice',
						action: 'Remove the background of an image',
					},
					{
						name: 'White Background',
						value: 'whiteBackground',
						description: 'Put the product on pure white at the photo\'s full size (JPEG)',
						action: 'Put a product photo on a white background',
					},
					{
						name: 'Get Credits',
						value: 'getAccount',
						description: 'Read the credits and free test photos left on your API key',
						action: 'Get the credits left on the API key',
					},
				],
				default: 'removeBackground',
			},
			{
				displayName: 'Input',
				name: 'inputType',
				type: 'options',
				options: [
					{ name: 'Binary File', value: 'binary', description: 'An image file from a previous node' },
					{ name: 'Image URL', value: 'url', description: 'A public link to the image' },
				],
				default: 'binary',
				displayOptions: { show: { operation: ['removeBackground', 'whiteBackground'] } },
			},
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				hint: 'The name of the input field that holds the image file (JPG, PNG or WebP, up to 22 MB)',
				displayOptions: { show: { operation: ['removeBackground', 'whiteBackground'], inputType: ['binary'] } },
			},
			{
				displayName: 'Image URL',
				name: 'imageUrl',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'https://example.com/product.jpg',
				displayOptions: { show: { operation: ['removeBackground', 'whiteBackground'], inputType: ['url'] } },
			},
			{
				displayName: 'Size',
				name: 'size',
				type: 'options',
				options: [
					{ name: 'Auto (Largest Available)', value: 'auto' },
					{ name: 'Full (up to 10 MP)', value: 'full' },
					{ name: 'HD (4 MP)', value: 'hd' },
					{ name: 'Medium (1.5 MP)', value: 'medium' },
					{ name: 'Preview (0.25 MP)', value: 'preview' },
				],
				default: 'auto',
				description: 'Result size, as in the remove.bg API. Every size costs the same: 1 credit ($0.01).',
				displayOptions: { show: { operation: ['removeBackground'] } },
			},
			{
				displayName: 'Format',
				name: 'format',
				type: 'options',
				options: [
					{ name: 'PNG (Transparent)', value: 'png' },
					{ name: 'JPG', value: 'jpg' },
					{ name: 'WebP', value: 'webp' },
				],
				default: 'png',
				displayOptions: { show: { operation: ['removeBackground'] } },
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['removeBackground'] } },
				options: [
					{
						displayName: 'Background Color',
						name: 'bgColor',
						type: 'color',
						default: '',
						description: 'A background colour for the result. Leave empty to keep the background transparent.',
					},
					{
						displayName: 'Crop to Subject',
						name: 'crop',
						type: 'boolean',
						default: false,
						description: 'Whether to crop off empty space around the subject',
					},
					{
						displayName: 'Crop Margin',
						name: 'cropMargin',
						type: 'string',
						default: '',
						placeholder: '5%',
						description: 'Margin around the cropped subject, in px or % (e.g. 30px or 5%)',
					},
					{
						displayName: 'Subject Type',
						name: 'type',
						type: 'options',
						options: [
							{ name: 'Auto', value: 'auto' },
							{ name: 'Product', value: 'product' },
							{ name: 'Person', value: 'person' },
							{ name: 'Car', value: 'car' },
						],
						default: 'auto',
					},
				],
			},
			{
				displayName: 'Output Binary Field',
				name: 'outputBinaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				hint: 'The name of the output field to put the result file in',
				displayOptions: { show: { operation: ['removeBackground', 'whiteBackground'] } },
			},
			{
				displayName:
					'Each finished photo costs 1 credit ($0.01). Failed photos are free. The first key comes with free test photos, which carry a small hresyurii.com mark.',
				name: 'notice',
				type: 'notice',
				default: '',
				displayOptions: { show: { operation: ['removeBackground', 'whiteBackground'] } },
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const operation = this.getNodeParameter('operation', itemIndex) as string;
				if (operation === 'getAccount') {
					const account = await sendJson.call(this, itemIndex, {
						method: 'GET',
						url: `${API_BASE}/v2/account`,
					});
					returnData.push({ json: account, pairedItem: { item: itemIndex } });
					continue;
				}
				if (operation !== 'removeBackground' && operation !== 'whiteBackground') {
					throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, { itemIndex });
				}
				const source = await readSource.call(this, itemIndex);
				const produced =
					operation === 'removeBackground'
						? await removeBackground.call(this, itemIndex, source)
						: await whiteBackground.call(this, itemIndex, source);
				const outputField = this.getNodeParameter('outputBinaryPropertyName', itemIndex, 'data') as string;
				const binaryData = await this.helpers.prepareBinaryData(
					produced.data,
					produced.fileName,
					produced.mimeType,
				);
				returnData.push({
					json: produced.json,
					binary: { ...(items[itemIndex].binary ?? {}), [outputField]: binaryData },
					pairedItem: { item: itemIndex },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex });
			}
		}

		return [returnData];
	}
}
