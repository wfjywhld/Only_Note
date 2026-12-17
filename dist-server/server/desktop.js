import { randomUUID } from 'node:crypto';
import express, { Router } from 'express';
import { defaultSettings } from '../src/shared/model.js';
import { createPair, imageFile, pairKey } from './capture.js';
import { Problem, requireValue, titleOf, uuid } from './errors.js';
import { importRoutes } from './imports/index.js';
import { availableNetworks, desktopRequest } from './network.js';
import { createNote, deleteNote } from './repository.js';
import { correctPerspective, validateCorners } from './imagery.js';
import { OcrQueue } from './ocrQueue.js';
import { moveTreeItem } from './tree.js';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
function parseSettings(value) {
    if (!value || !['STZhongsong', 'SimSun', 'Microsoft YaHei'].includes(value.font)
        || !Array.isArray(value.sizes) || value.sizes.length !== 5
        || value.sizes.some(size => !Number.isInteger(size) || size < 10 || size > 80)
        || !['auto', 3, 4, 5].includes(value.columns)
        || (value.imageRowHeight !== undefined && (!Number.isInteger(value.imageRowHeight) || value.imageRowHeight < 80 || value.imageRowHeight > 480))) {
        throw new Problem(400, '请检查字体、字号和图片列数');
    }
    const { font, sizes, columns, imageRowHeight = defaultSettings.imageRowHeight, theme = 'sage', paper = 'warm', autoScan = true, headingNumbers = true, textLineGap = defaultSettings.textLineGap, headingSizes = defaultSettings.headingSizes, highlightColor = defaultSettings.highlightColor } = value;
    if (!['sage', 'blue', 'sand', 'rose'].includes(theme) || !['warm', 'white'].includes(paper) ||
        typeof autoScan !== 'boolean' || typeof headingNumbers !== 'boolean') {
        throw new Problem(400, '外观或图片处理设置无效');
    }
    if (!Number.isInteger(textLineGap) || textLineGap < 0 || textLineGap > 30) {
        throw new Problem(400, '有字行增加的高度须为 0–30 px');
    }
    if (!Array.isArray(headingSizes) || headingSizes.length !== 5 ||
        headingSizes.some(size => !Number.isInteger(size) || size < 10 || size > 80) ||
        !['green', 'blue', 'pink', 'purple'].includes(highlightColor))
        throw new Problem(400, '请检查标题字号或荧光颜色');
    return { font, sizes, columns, imageRowHeight, theme, paper, autoScan, headingNumbers, textLineGap, headingSizes, highlightColor };
}
export function desktopRoutes(repo, assets, protocol, location, capturePort, lanEnabled) {
    const routes = Router();
    const ocr = new OcrQueue();
    routes.use((request, _response, next) => {
        if (!desktopRequest(request, protocol))
            throw new Problem(403, '仅电脑本机可以管理笔记');
        if (!['GET', 'HEAD'].includes(request.method) && request.header('x-onlynote') !== 'desktop') {
            throw new Problem(403, '请求必须来自电脑编辑页');
        }
        next();
    });
    routes.use(express.json({ limit: '8mb' }));
    for (const name of ['id', 'assetId'])
        routes.param(name, (_request, _response, next, value) => {
            if (typeof value !== 'string' || !uuid.test(value))
                throw new Problem(404, '找不到指定记录');
            next();
        });
    routes.get('/workspace', (_request, response) => {
        const { notebooks, notes, settings } = repo.read();
        response.json({
            notebooks: Object.values(notebooks),
            notes: Object.values(notes).map(({ id, notebookId, title, revision, schemaVersion, updatedAt, order }) => ({ id, notebookId, title, revision, schemaVersion, updatedAt, order })),
            settings,
        });
    });
    routes.post('/tree/move', async (request, response) => {
        const { item, parentId, afterId } = request.body ?? {};
        const valid = (value) => typeof value === 'string' && uuid.test(value);
        if (!item || !['folder', 'note'].includes(item.kind) || !valid(item.id)
            || (parentId !== undefined && !valid(parentId)) || (afterId !== undefined && !valid(afterId))) {
            throw new Problem(400, '文件移动参数无效');
        }
        await repo.change(state => { moveTreeItem(state, { item, parentId, afterId }); });
        response.sendStatus(204);
    });
    routes.put('/settings', async (request, response) => {
        const settings = parseSettings(request.body);
        await repo.change(state => { state.settings = settings; });
        response.json(settings);
    });
    routes.get('/storage', (_request, response) => { response.json(location.status()); });
    routes.put('/storage', async (request, response) => { response.json(await location.schedule(request.body?.path)); });
    routes.post('/notebooks', async (request, response) => {
        const parentId = request.body?.parentId;
        if (parentId !== undefined && (typeof parentId !== 'string' || !uuid.test(parentId)))
            throw new Problem(400, '父文件夹无效');
        const notebook = { id: randomUUID(), title: titleOf(request.body?.title), parentId };
        await repo.change(state => {
            let current = parentId;
            for (let depth = 1; current; depth++) {
                if (depth >= 3)
                    throw new Problem(400, '文件夹最多三层');
                current = requireValue(state.notebooks[current], '父文件夹不存在').parentId;
            }
            state.notebooks[notebook.id] = notebook;
        });
        response.status(201).json(notebook);
    });
    routes.patch('/notebooks/:id', async (request, response) => {
        const id = request.params.id;
        const title = titleOf(request.body?.title);
        response.json(await repo.change(state => {
            const notebook = requireValue(state.notebooks[id]);
            notebook.title = title;
            return notebook;
        }));
    });
    routes.delete('/notebooks/:id', async (request, response) => {
        const id = request.params.id;
        await repo.change(state => {
            requireValue(state.notebooks[id]);
            const deleting = new Set([id]);
            for (const parent of deleting) {
                for (const child of Object.values(state.notebooks))
                    if (child.parentId === parent)
                        deleting.add(child.id);
            }
            for (const note of Object.values(state.notes))
                if (deleting.has(note.notebookId))
                    deleteNote(state, note.id);
            for (const folder of deleting)
                delete state.notebooks[folder];
        });
        response.sendStatus(204);
    });
    routes.post('/notebooks/:id/notes', async (request, response) => {
        const id = request.params.id;
        const note = createNote(id, titleOf(request.body?.title));
        await repo.change(state => {
            requireValue(state.notebooks[id]);
            state.notes[note.id] = note;
        });
        response.status(201).json(note);
    });
    routes.get('/notes/:id', (request, response) => {
        response.json(requireValue(repo.read().notes[request.params.id]));
    });
    routes.patch('/notes/:id', async (request, response) => {
        const id = request.params.id;
        const title = titleOf(request.body?.title);
        response.json(await repo.change(state => {
            const note = requireValue(state.notes[id]);
            note.title = title;
            return note;
        }));
    });
    routes.delete('/notes/:id', async (request, response) => {
        const id = request.params.id;
        await repo.change(state => {
            requireValue(state.notes[id]);
            deleteNote(state, id);
        });
        response.sendStatus(204);
    });
    routes.put('/notes/:id', async (request, response) => {
        const { content, revision, cursor, acknowledged, saveId } = (request.body ?? {});
        if (!Number.isSafeInteger(revision) || revision < 0 || content?.type !== 'doc' || !Array.isArray(content.content)
            || (cursor !== null && (!Number.isSafeInteger(cursor) || cursor < 0))
            || typeof saveId !== 'string' || !uuid.test(saveId)
            || !Array.isArray(acknowledged) || acknowledged.length > 512
            || acknowledged.some(id => typeof id !== 'string' || !uuid.test(id))) {
            throw new Problem(400, '保存格式无效');
        }
        response.json(await repo.save(request.params.id, revision, { content, cursor, acknowledged, saveId }));
    });
    routes.get('/notes/:id/inbox', (request, response) => {
        const state = repo.read();
        const id = request.params.id;
        requireValue(state.notes[id]);
        response.json(Object.values(state.inbox).filter(event => event.noteId === id && !event.delivered).slice(0, 256));
    });
    routes.get('/networks', (_request, response) => { response.json(lanEnabled ? availableNetworks(capturePort()) : []); });
    routes.get('/capture-config', (_request, response) => {
        response.json({ port: capturePort(), lan: lanEnabled, usb: protocol === 'http' });
    });
    routes.post('/notes/:id/pair', async (request, response) => {
        const mode = request.body?.mode ?? 'lan';
        if (mode !== 'lan' && mode !== 'usb')
            throw new Problem(400, '连接方式无效');
        if (mode === 'lan' && !lanEnabled)
            throw new Problem(400, '当前只启用了 USB 采集，请切换连接方式');
        if (mode === 'usb' && protocol !== 'http')
            throw new Problem(400, 'USB 转发模式需要本机 HTTP 服务');
        const link = await createPair(repo, request.params.id, request.body?.address, capturePort(), protocol, mode);
        response.status(201).json(link);
    });
    routes.delete('/pair', async (request, response) => {
        const token = request.body?.token;
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token))
            throw new Problem(400, '配对凭证无效');
        await repo.change(state => { delete state.pairs[pairKey(token)]; });
        response.sendStatus(204);
    });
    routes.get('/assets/:assetId/ocr', (request, response) => {
        const asset = requireValue(repo.read().assets[request.params.assetId], '图片不存在');
        response.json(ocr.get(asset.assetId));
    });
    routes.post('/assets/:assetId/ocr', (request, response) => {
        const asset = requireValue(repo.read().assets[request.params.assetId], '图片不存在');
        response.status(202).json(ocr.enqueue(asset.assetId, assets.path(asset.assetId, false)));
    });
    routes.get('/assets/:assetId/:variant', (request, response, next) => {
        const asset = requireValue(repo.read().assets[request.params.assetId], '图片已不存在');
        const variant = request.params.variant;
        if (variant !== 'thumb' && variant !== 'original')
            throw new Problem(404, '找不到指定图片');
        const thumb = variant === 'thumb';
        response.type(thumb ? 'image/webp' : 'image/' + asset.format);
        response.sendFile(assets.path(asset.assetId, thumb), { cacheControl: false }, error => { if (error)
            next(error); });
    });
    routes.post('/notes/:id/pictures/:assetId/transform', async (request, response) => {
        const { id, assetId } = request.params;
        requireValue(repo.read().notes[id]);
        const previous = requireValue(repo.read().assets[assetId], '图片不存在');
        const source = assets.path(assetId, false);
        const action = request.body?.action;
        if (action !== 'rotate' && action !== 'perspective')
            throw new Problem(400, '请选择旋转或透视矫正');
        const bytes = action === 'rotate' ? await sharp(source).autoOrient().rotate(270).jpeg({ quality: 94 }).toBuffer()
            : await correctPerspective(await readFile(source), validateCorners(request.body?.corners));
        const picture = await assets.prepare(bytes, previous.source, { uploadId: previous.uploadId, page: previous.page });
        try {
            await repo.change(state => {
                requireValue(state.notes[id]);
                state.assets[picture.assetId] = picture;
            });
        }
        catch (error) {
            await assets.remove(picture.assetId);
            throw error;
        }
        response.status(201).json(picture);
    });
    routes.post('/notes/:id/pictures', imageFile, async (request, response) => {
        const id = request.params.id;
        if (typeof id !== 'string')
            throw new Problem(404, '找不到指定记录');
        requireValue(repo.read().notes[id]);
        if (!request.file)
            throw new Problem(400, '请选择一张图片');
        const picture = await assets.prepare(request.file.buffer, 'local');
        try {
            await repo.change(state => {
                requireValue(state.notes[id]);
                state.assets[picture.assetId] = picture;
            });
        }
        catch (error) {
            await assets.remove(picture.assetId);
            throw error;
        }
        response.status(201).json(picture);
    });
    routes.post('/notes/:id/pictures/:assetId/edit', imageFile, async (request, response) => {
        const { id, assetId } = request.params;
        if (typeof id !== 'string' || typeof assetId !== 'string')
            throw new Problem(404, '找不到指定图片');
        requireValue(repo.read().notes[id]);
        const previous = requireValue(repo.read().assets[assetId], '图片已不存在');
        if (!request.file)
            throw new Problem(400, '没有收到修改后的图片');
        const picture = await assets.prepare(request.file.buffer, previous.source, { uploadId: previous.uploadId, page: previous.page });
        try {
            await repo.change(state => {
                requireValue(state.notes[id]);
                state.assets[picture.assetId] = picture;
            });
        }
        catch (error) {
            await assets.remove(picture.assetId);
            throw error;
        }
        response.status(201).json(picture);
    });
    routes.use(importRoutes(repo, assets));
    routes.use(() => { throw new Problem(404, '接口不存在'); });
    return routes;
}
