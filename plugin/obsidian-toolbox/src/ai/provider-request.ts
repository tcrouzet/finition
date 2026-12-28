import type {HttpOptions} from './contracts';

export function postAI<T>(api: 'messages' | 'chat/completions' | 'responses', apiKey: string, baseUrl: string | undefined, body: object, send: (options: HttpOptions) => T): T {
    const headers: Record<string,string> = {'content-type':'application/json'};
    if (!baseUrl) {
        if (api === 'messages') Object.assign(headers,{'x-api-key':apiKey,'anthropic-version':'2023-06-01'});
        else headers.Authorization='Bearer '+apiKey;
    }
    const base=baseUrl ?? (api==='messages' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1');
    return send({url:base+'/'+api,method:'POST',contentType:'application/json',headers,body:JSON.stringify(body),throw:false});
}
