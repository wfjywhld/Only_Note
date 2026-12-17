import { readFile } from 'node:fs/promises';
import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { resolve } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import multer from 'multer';
import { Server } from 'socket.io';
import { AssetFiles } from './assets.js';
import { captureRoutes } from './capture.js';
import { desktopRoutes } from './desktop.js';
import { Problem } from './errors.js';
import { desktopRequest, loopback, privateAddress } from './network.js';
import { Repository } from './repository.js';
import { DataLocation } from './dataLocation.js';
const port = Number(process.env.PORT ?? 4173);
const capturePort = Number(process.env.ONLYNOTE_CAPTURE_PORT ?? (port === 0 ? 0 : port + 1));
const captureHost = process.env.ONLYNOTE_CAPTURE_HOST === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0';
if (![port, capturePort].every(value => Number.isInteger(value) && value >= 0 && value <= 65535)) {
    throw new Error('电脑端口和手机采集端口须为 0–65535 的整数');
}
const location = await DataLocation.open(resolve(process.env.ONLYNOTE_DATA_DIR ?? 'data'));
const root = location.status().current;
const isDev = process.argv.includes('--dev');
const keyPath = process.env.ONLYNOTE_TLS_KEY;
const certPath = process.env.ONLYNOTE_TLS_CERT;
if (Boolean(keyPath) !== Boolean(certPath))
    throw new Error('需要同时配置 TLS 证书和私钥');
const protocol = keyPath && certPath ? 'https' : 'http';
if (isDev) {
    const { build } = await import('vite');
    await build({ build: { emptyOutDir: false } });
}
const repo = await Repository.open(root);
const assets = new AssetFiles(resolve(root, 'assets'));
const app = express();
const phone = express();
app.disable('x-powered-by');
phone.disable('x-powered-by');
const tls = keyPath && certPath ? { key: await readFile(keyPath), cert: await readFile(certPath) } : undefined;
const server = tls ? httpsServer(tls, app) : httpServer(app);
const captureServer = tls ? httpsServer(tls, phone) : httpServer(phone);
const io = new Server(server, {
    serveClient: false,
    allowRequest: (request, callback) => callback(null, desktopRequest(request, protocol)),
    maxHttpBufferSize: 1024,
});
server.requestTimeout = 90_000;
captureServer.requestTimeout = 90_000;
const secureHeaders = (request, response, next) => {
    response.set({
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-store',
    });
    const remote = request.socket.remoteAddress;
    if (!privateAddress(remote) && !loopback(remote))
        throw new Problem(403, '此服务仅用于私有局域网');
    response.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    next();
};
app.use(secureHeaders);
phone.use(secureHeaders);
if (process.env.ONLYNOTE_LAUNCH_ID) {
    app.get('/api/launch-info', (request, response) => {
        if (!desktopRequest(request, protocol))
            throw new Problem(403, '仅电脑本机可以查询启动状态');
        response.json({ id: process.env.ONLYNOTE_LAUNCH_ID });
    });
}
app.use('/api', desktopRoutes(repo, assets, protocol, location, () => captureServer.address().port, captureHost === '0.0.0.0'));
phone.use('/api/capture', captureRoutes(repo, assets, io, protocol));
phone.use('/api', (_request, _response, next) => next(new Problem(403, '此端口只用于手机采集')));
app.get(['/', '/index.html'], (request, _response, next) => {
    if (!desktopRequest(request, protocol))
        throw new Problem(403, '请通过电脑显示的二维码打开手机采集页');
    next();
});
const dist = resolve('dist');
app.use('/assets', express.static(resolve(dist, 'assets'), { index: false, redirect: false }));
app.get('/', (_request, response) => { response.sendFile(resolve(dist, 'index.html')); });
phone.use('/assets', express.static(resolve(dist, 'assets'), { index: false, redirect: false }));
phone.get('/capture', (_request, response) => { response.sendFile(resolve(dist, 'index.html')); });
const errorHandler = (error, _request, response, next) => {
    if (response.headersSent) {
        next(error);
        return;
    }
    if (error instanceof Problem)
        response.status(error.status).json({ error: error.message });
    else if (error instanceof multer.MulterError || error.status === 413)
        response.status(413).json({ error: '文件或请求超过限制' });
    else if (error.status === 400)
        response.status(400).json({ error: '请求格式无效' });
    else {
        console.error(error);
        response.status(500).json({ error: '服务处理失败，请重试并查看电脑终端' });
    }
};
app.use(errorHandler);
phone.use(errorHandler);
captureServer.listen(capturePort, captureHost);
await once(captureServer, 'listening');
server.once('error', () => captureServer.close());
server.once('close', () => captureServer.close());
server.listen(port, '127.0.0.1', () => {
    const actual = server.address().port;
    console.log('OnlyNote  ' + protocol + '://localhost:' + actual);
    console.log('OnlyNote Capture ' + protocol + '://127.0.0.1:' + captureServer.address().port + '/capture');
});
export { server };
