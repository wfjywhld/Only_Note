import { posix } from 'node:path';
import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';
import { Problem } from '../errors.js';
const MB = 1024 * 1024;
export async function openPackage(data, signal) {
    let zip;
    try {
        zip = await fromBufferPromise(data, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
    }
    catch {
        throw new Problem(422, '文件不是有效的 Office ZIP 文档');
    }
    const files = new Map();
    let total = 0;
    try {
        if (zip.entryCount > 2400)
            throw new Problem(413, '文档内文件数量超过限制');
        for await (const entry of zip.eachEntry()) {
            signal?.throwIfAborted();
            const name = entry.fileName;
            // eslint-disable-next-line no-control-regex -- Reject control characters in ZIP part names.
            if (/[:\u0000-\u001f]/.test(name) || files.has(name) || entry.isEncrypted())
                throw new Problem(422, '文档路径重复、无效或加密');
            if (name.endsWith('/'))
                continue;
            const xml = /\.(xml|rels|svg)$/i.test(name);
            total += entry.uncompressedSize;
            if (entry.uncompressedSize > (xml ? 6 : 25) * MB || total > 105 * MB) {
                throw new Problem(413, '文档解压后体积超过限制');
            }
            const stream = await zip.openReadStreamPromise(entry);
            const chunks = [];
            for await (const chunk of stream) {
                signal?.throwIfAborted();
                chunks.push(chunk);
            }
            files.set(name, Buffer.concat(chunks));
        }
        return files;
    }
    catch (error) {
        if (error instanceof Problem || signal?.aborted)
            throw error;
        throw new Problem(422, '文档 ZIP 内容损坏或不受支持');
    }
    finally {
        zip.close();
    }
}
export function readXml(data) {
    if (!data)
        throw new Problem(422, '文档缺少必要的 XML 内容');
    let root;
    let count = 0;
    const stack = [];
    const parser = new SaxesParser({ xmlns: true });
    parser.on('doctype', () => { throw new Problem(422, 'Office 文档不允许包含 DTD 或外部实体'); });
    parser.on('opentag', tag => {
        if (stack.length >= 64 || ++count > 150_000)
            throw new Problem(413, '文档 XML 结构超过限制');
        const element = { name: tag.local, ns: tag.uri, attrs: tag.attributes, children: [], text: '' };
        const parent = stack.at(-1);
        if (parent)
            parent.children.push(element);
        else
            root = element;
        stack.push(element);
    });
    parser.on('closetag', () => { stack.pop(); });
    const addText = (value) => { const element = stack.at(-1); if (element)
        element.text += value; };
    parser.on('text', addText);
    parser.on('cdata', addText);
    try {
        const utf16 = data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
        parser.write(new TextDecoder(utf16, { fatal: true }).decode(data)).close();
    }
    catch (error) {
        if (error instanceof Problem)
            throw error;
        throw new Problem(422, '文档 XML 损坏或不受支持');
    }
    if (!root)
        throw new Problem(422, '文档的 XML 内容为空');
    return root;
}
export function child(node, name) { return node?.children.find(item => item.name === name); }
export function attr(node, name, relationship = false) {
    return node && Object.values(node.attrs).find(item => item.local === name &&
        (!relationship || /\/relationships$/.test(item.uri)))?.value;
}
export function* walk(node) {
    yield node;
    const children = node.name === 'AlternateContent'
        ? (child(node, 'Choice') ?? child(node, 'Fallback'))?.children ?? []
        : node.children;
    for (const item of children)
        yield* walk(item);
}
export function relationTarget(owner, raw) {
    if (!raw)
        return undefined;
    let target;
    try {
        target = decodeURIComponent(raw);
    }
    catch {
        return undefined;
    }
    // eslint-disable-next-line no-control-regex -- Reject control characters in ZIP relationship targets.
    if (/[:\\?#\u0000-\u001f]/.test(target) || target.startsWith('//'))
        return undefined;
    const result = target.startsWith('/') ? posix.normalize(target.slice(1)) : posix.normalize(posix.join(posix.dirname(owner), target));
    if (result === '..' || result.startsWith('../'))
        return undefined;
    return result;
}
export function relations(files, owner) {
    const name = posix.join(posix.dirname(owner), '_rels', posix.basename(owner) + '.rels');
    const xml = files.get(name);
    const result = new Map();
    if (xml)
        for (const node of readXml(xml).children) {
            const id = attr(node, 'Id');
            if (!id || /^external$/i.test(attr(node, 'TargetMode') ?? ''))
                continue;
            const target = relationTarget(owner, attr(node, 'Target'));
            if (target)
                result.set(id, target);
        }
    return result;
}
