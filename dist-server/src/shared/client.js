export class RequestError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
export async function request(url, init) {
    const response = await fetch(url, { cache: 'no-store', ...init });
    if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new RequestError(response.status, payload?.error ?? '请求失败（' + response.status + '）');
    }
    if (response.status === 204)
        return undefined;
    return response.json();
}
export function desktop(path, method = 'GET', body, signal) {
    const headers = { 'X-OnlyNote': 'desktop' };
    if (body && !(body instanceof FormData))
        headers['Content-Type'] = 'application/json';
    return request('/api' + path, {
        method, headers, signal, body: body instanceof FormData ? body : body && JSON.stringify(body),
    });
}
export function fileForm(file) {
    const form = new FormData();
    form.append('file', file);
    return form;
}
export function assetUrl(assetId, variant) {
    return '/api/assets/' + encodeURIComponent(assetId) + '/' + variant;
}
export function newId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
export function message(error) {
    if (error instanceof TypeError)
        return '连接失败，请检查网络或电脑服务';
    return error instanceof Error ? error.message : '操作失败，请重试';
}
