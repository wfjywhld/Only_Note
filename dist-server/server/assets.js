import { randomUUID } from 'node:crypto';
import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { MAX_IMAGE_BYTES } from '../src/shared/model.js';
import { Problem } from './errors.js';
const types = ['jpeg', 'png', 'webp'];
function signature(bytes) {
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
        return 'jpeg';
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
        return 'png';
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
        return 'webp';
}
async function writeAsset(path, data) {
    const handle = await open(path, 'wx');
    try {
        await handle.writeFile(data);
        await handle.sync();
    }
    finally {
        await handle.close();
    }
}
export class AssetFiles {
    root;
    constructor(root) {
        this.root = root;
    }
    path(id, thumbnail) { return join(this.root, id + (thumbnail ? '.thumb.webp' : '.original')); }
    async remove(id) {
        await Promise.all([true, false].map(thumb => unlink(this.path(id, thumb)).catch(() => undefined)));
    }
    async prepare(bytes, source, details = {}) {
        if (bytes.length > MAX_IMAGE_BYTES)
            throw new Problem(413, '单张图片限 25 MB');
        const detected = signature(bytes);
        if (!detected)
            throw new Problem(415, '请选择 JPEG、PNG 或 WebP 图片');
        const image = sharp(bytes, { limitInputPixels: 65_000_000, failOn: 'warning' });
        let metadata;
        let thumbnail;
        try {
            metadata = await image.metadata();
            if (metadata.format !== detected || !types.includes(metadata.format) || !metadata.width || !metadata.height)
                throw new Error();
            thumbnail = await image.autoOrient().resize(680, 460, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 84 }).toBuffer();
        }
        catch {
            throw new Problem(415, '图片无法解码，或超过像素限制');
        }
        const id = randomUUID();
        await mkdir(this.root, { recursive: true });
        try {
            await writeAsset(this.path(id, false), bytes);
            await writeAsset(this.path(id, true), thumbnail);
        }
        catch (error) {
            await this.remove(id);
            throw error;
        }
        const { width, height } = metadata.autoOrient ?? metadata;
        return { assetId: id, source, format: detected, bytes: bytes.length, width: width, height: height, ...details };
    }
}
