import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class HresApi implements ICredentialType {
	name = 'hresApi';

	displayName = 'HRES API';

	icon: Icon = { light: 'file:../icons/hres.svg', dark: 'file:../icons/hres.dark.svg' };

	documentationUrl = 'https://api.hresyurii.com/docs';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Your HRES API key. Get one at https://api.hresyurii.com/keys?src=integ-n8n&n=2 (the first key comes with free test photos).',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				'X-Api-Key': '={{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.hresyurii.com',
			url: '/v1.0/account',
			method: 'GET',
		},
	};
}
