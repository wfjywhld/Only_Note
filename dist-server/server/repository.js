import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultSettings, emptyDocument } from '../src/shared/model.js';
import { Problem, requireValue } from './errors.js';
export function createNote(notebookId, title, content = emptyDocument) {
    return {
        id: randomUUID(), notebookId, title, content, schemaVersion: 1,
        cursor: null, revision: 0, updatedAt: new Date().toISOString(),
    };
}
export async function replace(file, data) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
        const handle = await open(temporary, 'wx');
        try {
            await handle.writeFile(data, 'utf8');
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        for (let attempt = 0;; attempt++) {
            try {
                await rename(temporary, file);
                break;
            }
            catch (error) {
                if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code ?? ''))
                    throw error;
                await new Promise(resolve => setTimeout(resolve, 15 * (attempt + 1)));
            }
        }
    }
    finally {
        await unlink(temporary).catch(() => undefined);
    }
}
async function readState(file) {
    const state = JSON.parse(await readFile(file, 'utf8'));
    if (state.version !== 1 || !state.notes || !state.notebooks || !state.settings || !state.assets || !state.inbox || !state.pairs) {
        throw new Error('本地数据格式不受支持');
    }
    const { font, sizes, columns, imageRowHeight, textLineGap } = state.settings;
    const previousDefaultGap = 'bodyLevel' in state.settings && textLineGap === 2;
    state.settings = {
        font, sizes, columns: imageRowHeight === undefined && columns === 3 ? 'auto' : columns,
        imageRowHeight: imageRowHeight ?? defaultSettings.imageRowHeight,
        theme: state.settings.theme ?? defaultSettings.theme,
        paper: state.settings.paper ?? defaultSettings.paper,
        autoScan: state.settings.autoScan ?? defaultSettings.autoScan,
        headingNumbers: state.settings.headingNumbers ?? defaultSettings.headingNumbers,
        textLineGap: previousDefaultGap ? defaultSettings.textLineGap : textLineGap ?? defaultSettings.textLineGap,
        headingSizes: state.settings.headingSizes ?? defaultSettings.headingSizes,
        highlightColor: state.settings.highlightColor ?? defaultSettings.highlightColor,
    };
    return state;
}
export class Repository {
    state;
    writes = Promise.resolve();
    file;
    constructor(root, state) {
        this.state = state;
        this.file = join(root, 'store.json');
    }
    static async open(root) {
        await mkdir(root, { recursive: true });
        const file = join(root, 'store.json');
        let state;
        try {
            state = await readState(file);
        }
        catch (primary) {
            try {
                state = await readState(file + '.bak');
                console.warn('从 store.json.bak 恢复本地数据。');
            }
            catch (backup) {
                if (primary.code !== 'ENOENT' || backup.code !== 'ENOENT')
                    throw primary;
                const notebook = { id: randomUUID(), title: '我的笔记本' };
                const note = createNote(notebook.id, '随手记');
                state = {
                    version: 1, notebooks: { [notebook.id]: notebook }, notes: { [note.id]: note },
                    settings: structuredClone(defaultSettings), assets: {}, pairs: {}, inbox: {},
                };
            }
            await replace(file, JSON.stringify(state));
        }
        return new Repository(root, state);
    }
    read() { return this.state; }
    change(apply) {
        const write = this.writes.then(async () => {
            const next = structuredClone(this.state);
            const result = apply(next);
            await replace(this.file + '.bak', JSON.stringify(this.state));
            await replace(this.file, JSON.stringify(next));
            this.state = next;
            return result;
        });
        this.writes = write.catch(() => undefined);
        return write;
    }
    save(id, revision, data) {
        return this.change(state => {
            const note = requireValue(Object.hasOwn(state.notes, id) ? state.notes[id] : undefined);
            if (note.lastSaveId === data.saveId)
                return { revision: note.revision, updatedAt: note.updatedAt };
            if (note.revision !== revision)
                throw new Problem(409, '笔记已在另一窗口更新。请保留此处编辑内容后重新打开笔记。');
            const next = { ...note, content: data.content, cursor: data.cursor, lastSaveId: data.saveId,
                revision: revision + 1, updatedAt: new Date().toISOString() };
            for (const eventId of data.acknowledged) {
                const event = state.inbox[eventId];
                if (event?.noteId === id)
                    event.delivered = true;
            }
            state.notes[id] = next;
            return { revision: next.revision, updatedAt: next.updatedAt };
        });
    }
}
export function deleteNote(state, noteId) {
    delete state.notes[noteId];
    for (const [token, pair] of Object.entries(state.pairs))
        if (pair.noteId === noteId)
            delete state.pairs[token];
    for (const [id, event] of Object.entries(state.inbox))
        if (event.noteId === noteId)
            delete state.inbox[id];
}
