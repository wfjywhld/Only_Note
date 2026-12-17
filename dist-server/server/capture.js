import { createHash, randomBytes } from 'node:crypto';
import { json, Router } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { MAX_IMAGE_BYTES } from '../src/shared/model.js';
import { Problem, requireValue, uuid } from './errors.js';
import { availableNetworks, loopback, privateAddress, sameOrigin } from './network.js';
import { correctPerspective, detectCorners, parseCorners } from './imagery.js';
export function pairKey(token) { return createHash('sha256').update(token).digest('hex'); }
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const codes = new Map();
function newCode(token) {
    const now = Date.now();
    for (const [code, item] of codes)
        if (item.expiresAt <= now)
            codes.delete(code);
    let code;
    do {
        code = Array.from(randomBytes(8), value => alphabet[value % 32]).join('');
    } while (codes.has(code));
    if (codes.size >= 512)
        codes.delete(codes.keys().next().value);
    const expiresAt = now + 5 * 60_000;
    codes.set(code, { token, expiresAt });
    return { code, codeExpiresAt: expiresAt };
}
function paired(state, token) {
    const pair = state.pairs[token];
    if (!pair || pair.expiresAt <= Date.now() || !state.notes[pair.noteId]) {
        throw new Problem(401, '配对已断开或过期，请在电脑重新生成二维码');
    }
    return pair;
}
const file = multer({ storage: multer.memoryStorage(), limits: {
        files: 1, fileSize: MAX_IMAGE_BYTES, fields: 0, parts: 2,
    } }).single('file');
export const imageFile = file;
function clientTime(value, min, max) {
    if (!value)
        return undefined;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : undefined;
}
export function captureRoutes(repo, assets, io, protocol) {
    const routes = Router();
    const active = new Set();
    let visionBusy = false;
    const rate = new Map();
    const redemption = new Map();
    function tokenOf(request) {
        const match = /^Bearer ([a-f0-9]{64})$/.exec(request.header('authorization') ?? '');
        if (!match)
            throw new Problem(401, '请扫描电脑上显示的配对二维码');
        return pairKey(match[1]);
    }
    routes.use((request, _response, next) => {
        const remote = request.socket.remoteAddress;
        if ((!privateAddress(remote) && !loopback(remote)) || !sameOrigin(request, protocol)) {
            throw new Problem(403, '请使用可信的私有局域网');
        }
        next();
    });
    routes.get('/health', (_request, response) => { response.json({ service: 'OnlyNote Capture' }); });
    routes.post('/redeem', json({ limit: '1kb' }), (request, response) => {
        const now = Date.now();
        const remote = request.socket.remoteAddress ?? '';
        for (const [address, item] of redemption)
            if (item.expiresAt <= now)
                redemption.delete(address);
        const attempts = redemption.get(remote) ?? { count: 0, expiresAt: now + 60_000 };
        if (attempts.count >= 12)
            throw new Problem(429, '尝试次数过多，请等一分钟后再试');
        attempts.count++;
        redemption.set(remote, attempts);
        const code = typeof request.body?.code === 'string' ? request.body.code.replace(/\s/g, '').toUpperCase() : '';
        const item = codes.get(code);
        if (!item || item.expiresAt <= now)
            throw new Problem(401, '配对码无效或已过期，请在电脑生成新的配对码');
        paired(repo.read(), pairKey(item.token));
        codes.delete(code);
        response.json({ token: item.token });
    });
    routes.get('/session', (request, response) => {
        const state = repo.read();
        const pair = paired(state, tokenOf(request));
        response.json({ title: state.notes[pair.noteId].title, scope: pair.noteId, expiresAt: pair.expiresAt, serverTime: Date.now(),
            autoScan: state.settings.autoScan });
    });
    routes.post(['/corners', '/perspective'], (request, _response, next) => {
        paired(repo.read(), tokenOf(request));
        if (visionBusy)
            throw new Problem(429, '图像处理忙，请稍后重试');
        next();
    }, file, async (request, response) => {
        if (!request.file)
            throw new Problem(400, '没有收到图片');
        if (visionBusy)
            throw new Problem(429, '图像处理忙，请稍后重试');
        visionBusy = true;
        try {
            if (request.path === '/corners')
                response.json(await detectCorners(request.file.buffer));
            else
                response.type('image/jpeg').send(await correctPerspective(request.file.buffer, parseCorners(request.header('x-scan-corners'))));
        }
        finally {
            visionBusy = false;
        }
    });
    routes.delete('/session', async (request, response) => {
        const token = tokenOf(request);
        paired(repo.read(), token);
        await repo.change(state => { delete state.pairs[token]; });
        response.sendStatus(204);
    });
    routes.post('/uploads', (request, response, next) => {
        const token = tokenOf(request);
        const state = repo.read();
        const pair = paired(state, token);
        const id = request.header('x-upload-id');
        if (!id || !uuid.test(id))
            throw new Problem(400, '上传缺少有效标识');
        if (state.inbox[id]) {
            if (state.inbox[id].noteId !== pair.noteId)
                throw new Problem(409, '上传标识已用于其他笔记');
            response.json(state.inbox[id]);
            return;
        }
        if (active.has(token) || active.size >= 4)
            throw new Problem(429, '上传繁忙，请稍后重试');
        const now = Date.now();
        for (const [key, times] of rate)
            if (times.at(-1) < now - 60_000)
                rate.delete(key);
        const times = (rate.get(token) ?? []).filter(time => time > now - 60_000);
        if (times.length >= 90)
            throw new Problem(429, '上传过于频繁，请稍后重试');
        rate.set(token, [...times, now]);
        active.add(token);
        let processing = false;
        response.once('close', () => { if (!processing)
            active.delete(token); });
        file(request, response, error => {
            if (error || !request.file || request.aborted) {
                active.delete(token);
                next(error || new Problem(400, '没有收到图片'));
                return;
            }
            processing = true;
            const receivedAt = Date.now();
            const pickedAt = clientTime(request.header('x-picked-at'), receivedAt - 8 * 60 * 60_000, receivedAt + 2_000);
            const clockErrorMs = clientTime(request.header('x-clock-error-ms'), 0, 10_000);
            const returnedMs = clientTime(request.header('x-returned-ms'), 0, 600_000);
            void (async () => {
                const asset = await assets.prepare(request.file.buffer, 'phone', { uploadId: id });
                const arrival = { id, picture: asset, noteId: pair.noteId, bytes: asset.bytes, receivedAt, readyAt: Date.now(),
                    pickedAt, clockErrorMs, returnedMs };
                try {
                    const result = await repo.change(state => {
                        const current = paired(state, token);
                        if (current.noteId !== pair.noteId)
                            throw new Problem(409, '拍摄目标已变更');
                        if (state.inbox[id]) {
                            if (state.inbox[id].noteId !== current.noteId)
                                throw new Problem(409, '上传标识已用于其他笔记');
                            return state.inbox[id];
                        }
                        state.assets[asset.assetId] = asset;
                        state.inbox[id] = arrival;
                        return arrival;
                    });
                    if (result.picture.assetId !== asset.assetId)
                        await assets.remove(asset.assetId);
                    io.emit('arrival', { noteId: pair.noteId });
                    response.json(result);
                }
                catch (error) {
                    await assets.remove(asset.assetId);
                    throw error;
                }
            })().catch(next).finally(() => active.delete(token));
        });
    });
    return routes;
}
export async function createPair(repo, noteId, address, port, protocol, mode) {
    if (mode === 'lan' && !availableNetworks(port).some(network => network.address === address)) {
        throw new Problem(400, '请选择电脑当前可用的局域网地址');
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = Date.now() + 4 * 60 * 60_000;
    const host = mode === 'usb' ? '127.0.0.1' : address;
    const url = protocol + '://' + host + ':' + port + '/capture#' + token;
    const qr = await QRCode.toDataURL(url, { width: 260, margin: 2 });
    await repo.change(state => {
        requireValue(state.notes[noteId]);
        for (const [key, pair] of Object.entries(state.pairs))
            if (pair.expiresAt <= Date.now())
                delete state.pairs[key];
        state.pairs[pairKey(token)] = { noteId, expiresAt };
    });
    return { token, expiresAt, url, qr, mode, ...newCode(token) };
}
