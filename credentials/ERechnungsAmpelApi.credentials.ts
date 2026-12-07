import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class ERechnungsAmpelApi implements ICredentialType {
	name = 'eRechnungsAmpelApi';

	displayName = 'eRechnungsAmpel API';

	icon: Icon = {
		light: 'file:../nodes/ERechnungsAmpel/erechnungsampel.svg',
		dark: 'file:../nodes/ERechnungsAmpel/erechnungsampel.dark.svg',
	};

	documentationUrl = 'https://erechnungsampel.de/en/docs/authentication';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'era_live_...',
			description:
				'API key created in your eRechnungsAmpel dashboard (starts with era_live_). Included from the Free plan (50 checks/month, up to 2 active keys; Starter: 500; Pro: 3,000).',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.erechnungsampel.de',
			required: true,
			description: 'Base URL of the eRechnungsAmpel API',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/v1/account',
			method: 'GET',
		},
	};
}
