import { copyFile, cp, mkdir, readFile, readdir, rename, rmdir, stat, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Problem } from './errors.js';
import { replace } from './repository.js';
async function absent(operation) {
    try {
        return await operation;
    }
    catch (error) {
        if (error.code !== 'ENOENT')
            throw error;
        return undefined;
    }
}
function contains(root, target) {
    const path = relative(root, target);
    return !path || (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep));
}
export class DataLocation {
    base;
    reserved;
    value;
    saving = false;
    constructor(base, reserved, value) {
        this.base = base;
        this.reserved = reserved;
        this.value = value;
    }
    static async open(base) {
        await mkdir(base, { recursive: true });
        base = await realpath(base);
        const config = join(base, 'location.json');
        const stored = await absent(readFile(config, 'utf8'));
        const value = stored ? JSON.parse(stored) : { current: base };
        const reserved = await Promise.all(['dist', 'dist-server'].map(async (path) => await absent(realpath(resolve(path))) ?? resolve(path)));
        const location = new DataLocation(base, reserved, value);
        if (value.pending) {
            try {
                await location.migrate(value.current, value.pending);
                const next = { current: value.pending };
                await replace(config, JSON.stringify(next));
                location.value = next;
            }
            catch (error) {
                console.error('保存目录迁移未完成', error);
                location.value = { ...value, error: '目录迁移未完成。应用仍在使用当前目录，请选择一个可写的空目录。' };
            }
        }
        return location;
    }
    status() { return this.value; }
    async schedule(path) {
        if (this.saving)
            throw new Problem(409, '正在保存目录设置');
        if (typeof path !== 'string' || path.length > 1000 || !isAbsolute(path.trim())
            || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path.trim()))) {
            throw new Problem(400, '请输入本机磁盘的完整目录路径');
        }
        this.saving = true;
        try {
            const requested = resolve(path.trim());
            const existing = await absent(stat(requested));
            if (existing && !existing.isDirectory())
                throw new Problem(400, '请选择目录');
            const parent = await realpath(dirname(requested)).catch(() => {
                throw new Problem(400, '上一级目录不存在或无法访问');
            });
            const destination = existing ? await realpath(requested) : join(parent, basename(requested));
            const current = this.value.current;
            if (this.reserved.some(root => contains(root, destination) || contains(destination, root))) {
                throw new Problem(400, '请选择应用构建目录之外的路径');
            }
            if (relative(current, destination) && [this.base, current].some(root => contains(root, destination) || contains(destination, root))) {
                throw new Problem(400, '请选择当前数据目录之外的目录');
            }
            const next = relative(current, destination) ? { current, pending: destination } : { current };
            if (next.pending && existing && (await readdir(destination)).length)
                throw new Problem(400, '请选择空目录或尚未创建的目录');
            await replace(join(this.base, 'location.json'), JSON.stringify(next));
            this.value = next;
            return next;
        }
        finally {
            this.saving = false;
        }
    }
    async migrate(source, destination) {
        if (this.reserved.some(root => contains(root, destination) || contains(destination, root)))
            throw new Error('Reserved destination');
        // A completed rename can be resumed if the app stopped before updating its pointer.
        const marker = join(destination, '.onlynote-migration.json');
        const storeFile = join(source, 'store.json');
        const fingerprint = (bytes) => createHash('sha256').update(bytes).digest('hex');
        const digest = fingerprint(await readFile(storeFile));
        const snapshot = JSON.stringify({ source, destination, digest });
        const previous = await absent(readFile(marker, 'utf8'));
        if (previous === snapshot) {
            const committed = await absent(readFile(join(destination, 'store.json')));
            if (committed && fingerprint(committed) === digest)
                return;
        }
        const target = await absent(stat(destination));
        if (target && (await readdir(destination)).length)
            throw new Error('Destination is not empty');
        const stage = join(dirname(destination), '.onlynote-' + randomUUID());
        await mkdir(stage);
        try {
            for (const name of ['store.json', 'store.json.bak']) {
                if (await absent(stat(join(source, name))))
                    await copyFile(join(source, name), join(stage, name), constants.COPYFILE_EXCL);
            }
            const sourceAssets = join(source, 'assets');
            if (await absent(stat(sourceAssets)))
                await cp(sourceAssets, join(stage, 'assets'), { recursive: true, errorOnExist: true, force: false });
            if (fingerprint(await readFile(join(stage, 'store.json'))) !== digest)
                throw new Error('Source changed during migration');
            await replace(join(stage, '.onlynote-migration.json'), snapshot);
            if (target)
                await rmdir(destination);
            await rename(stage, destination);
        }
        finally {
            const staged = await absent(realpath(stage));
            if (staged === stage && dirname(staged) === dirname(destination) && basename(staged).startsWith('.onlynote-')) {
                await rm(staged, { recursive: true, force: true }).catch(error => console.error('未清理迁移临时目录', error));
            }
        }
    }
}
