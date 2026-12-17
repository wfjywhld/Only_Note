import { networkInterfaces } from 'node:os';
function ipv4(address = '') { return address.replace(/^::ffff:/, ''); }
export function privateAddress(address) {
    return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ipv4(address));
}
export function loopback(address) {
    return ipv4(address) === '127.0.0.1' || address === '::1';
}
export function sameOrigin(request, protocol) {
    const origin = request.headers.origin;
    return (!origin || origin === protocol + '://' + request.headers.host)
        && request.headers['sec-fetch-site'] !== 'cross-site';
}
export function desktopRequest(request, protocol) {
    return loopback(request.socket.remoteAddress)
        && /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host ?? '')
        && sameOrigin(request, protocol);
}
export function availableNetworks(port, interfaces = networkInterfaces()) {
    const networks = [];
    for (const [alias, entries] of Object.entries(interfaces)) {
        for (const item of entries ?? []) {
            if (item.family === 'IPv4' && !item.internal && privateAddress(item.address)) {
                networks.push({ alias, address: item.address, port });
            }
        }
    }
    return networks.sort((a, b) => Number(/virtual|wsl|hyper-v/i.test(a.alias)) - Number(/virtual|wsl|hyper-v/i.test(b.alias)));
}
