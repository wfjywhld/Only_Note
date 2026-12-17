import { Router } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { MAX_OFFICE_BYTES } from '../../src/shared/model.js';
import { Problem, requireValue, uuid } from '../errors.js';
import { createNote } from '../repository.js';
import { openPackage } from './package.js';
import { readSlides } from './ppt.js';
import { readWord } from './word.js';
import { readPdf } from './pdf.js';
const adapters = {
    docx: ({ files, settings, signal, image }) => readWord(files, settings, image, signal),
    pptx: ({ files, signal, image, report }) => readSlides(files, image, report, signal),
    pdf: ({ raw, settings, image, report, signal }) => readPdf(raw, settings, image, report, signal),
};
const officeFile = multer({ storage: multer.memoryStorage(), limits: {
        files: 1, fileSize: MAX_OFFICE_BYTES, fields: 0, parts: 2,
    }, preservePath: false }).single('file');
export function importRoutes(repo, assets) {
    const routes = Router({ mergeParams: true });
    let busy = false;
    routes.post('/notebooks/:id/import', (request, response, next) => {
        if (busy)
            throw new Problem(429, '已有导入任务，请完成或取消后重试');
        const id = request.params.id;
        if (typeof id !== 'string' || !uuid.test(id))
            throw new Problem(404, '找不到指定笔记本');
        requireValue(repo.read().notebooks[id]);
        busy = true;
        response.once('close', () => { if (!response.locals.importWorking)
            busy = false; });
        next();
    }, officeFile, async (request, response) => {
        const id = request.params.id;
        const file = request.file;
        if (typeof id !== 'string')
            throw new Problem(404, '找不到指定笔记本');
        requireValue(repo.read().notebooks[id]);
        if (!file)
            throw new Problem(400, '请选择 Word 或 PPT 文件');
        const codec = Buffer.from(file.originalname, 'latin1').toString('utf8');
        const fileName = codec.includes('�') ? file.originalname : codec;
        const suffix = /\.([a-z]+)$/i.exec(fileName)?.[1].toLowerCase() ?? '';
        const adapter = adapters[suffix];
        if (!adapter || !Object.hasOwn(adapters, suffix))
            throw new Problem(415, '请选择 .docx、.pptx 或 .pdf 文件。');
        const target = suffix === 'pptx' && typeof request.query.note === 'string' && uuid.test(request.query.note)
            ? request.query.note : undefined;
        // eslint-disable-next-line no-control-regex -- Strip control characters from the displayed filename.
        const base = (fileName.replace(/\.[^.]+$/, '').replace(/[\x00-\x1f/\\]/g, ' ').trim() || '导入笔记').slice(0, 105);
        const cancellation = new AbortController();
        const timeoutMs = Number(process.env.ONLYNOTE_IMPORT_TIMEOUT_MS ?? 120_000);
        const timeout = setTimeout(() => cancellation.abort(new Problem(504, '导入超时。请缩小文件或减少页数后重试。')), timeoutMs);
        const staged = [];
        let committed = false;
        const cancel = () => { if (!response.writableEnded)
            cancellation.abort(new Problem(499, '导入已取消')); };
        response.on('close', cancel);
        response.type('application/x-ndjson; charset=utf-8');
        const send = (event) => { if (!response.destroyed)
            response.write(JSON.stringify(event) + '\n'); };
        const report = (message) => send({ progress: message });
        response.locals.importWorking = true;
        try {
            report('正在校验和读取文件');
            const files = suffix === 'pdf' ? new Map() : await openPackage(file.buffer, cancellation.signal);
            const result = await adapter({
                files, raw: file.buffer, settings: repo.read().settings, signal: cancellation.signal, report,
                image: async (data, page) => {
                    cancellation.signal.throwIfAborted();
                    const asset = await assets.prepare(data, suffix === 'docx' ? 'word' : suffix === 'pdf' ? 'pdf' : 'ppt', { page });
                    staged.push(asset);
                    return asset;
                },
            });
            const note = await repo.change(state => {
                cancellation.signal.throwIfAborted();
                send({ progress: '正在保存导入结果', committing: true });
                requireValue(state.notebooks[id]);
                const titles = new Set(Object.values(state.notes).filter(note => note.notebookId === id).map(note => note.title));
                let name = base;
                for (let index = 2; titles.has(name); index++)
                    name = base + ' (' + index + ')';
                const existing = target ? requireValue(state.notes[target], '待导入笔记已不存在') : undefined;
                if (existing && existing.notebookId !== id)
                    throw new Problem(400, '请选择此笔记所在的笔记本');
                const note = existing ?? createNote(id, name, result.content);
                if (result.pictures?.length) {
                    note.slideDecks = [...(note.slideDecks ?? []), { id: randomUUID(), title: base, pictures: result.pictures }];
                }
                for (const asset of staged)
                    state.assets[asset.assetId] = asset;
                state.notes[note.id] = note;
                return note;
            });
            committed = true;
            send({ result: { note, warnings: result.warnings } });
        }
        catch (caught) {
            if (!committed)
                await Promise.all(staged.map(asset => assets.remove(asset.assetId)));
            const error = cancellation.signal.aborted ? cancellation.signal.reason : caught;
            if (!(error instanceof Problem))
                console.error(error);
            send({ error: error instanceof Problem ? error.message : '导入失败，请检查文档内容后重试。' });
        }
        finally {
            clearTimeout(timeout);
            response.off('close', cancel);
            busy = false;
            response.end();
        }
    });
    return routes;
}
