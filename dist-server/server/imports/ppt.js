import { Worker } from 'node:worker_threads';
import JSZip from 'jszip';
import { Problem } from '../errors.js';
import { attr, child, openPackage, readXml, relations, relationTarget, walk } from './package.js';
const maxSlides = 80;
const pptWarnings = 'PPT 按静态画面导入。动画、视频、字体替换和部分复杂版式可能与原稿不同。';
async function validateParts(files, signal, nested = false) {
    for (const [name, data] of files) {
        signal.throwIfAborted();
        if (/(^|\/)(activeX|vba[^/]*|externalLinks|customUI)(\/|\.|$)/i.test(name)) {
            throw new Problem(422, '此演示文稿包含宏、活动控件或外部数据。请另存为静态 PPTX 后重试。');
        }
        if (!nested && /\/embeddings\//i.test(name)) {
            if (!/\.xlsx$/i.test(name))
                throw new Problem(422, '此演示文稿含嵌入对象。请移除该对象后重试。');
            await validateParts(await openPackage(data, signal), signal, true);
        }
        if (!/\.(xml|rels|svg)$/i.test(name))
            continue;
        const xml = readXml(data);
        if (/\.rels$/i.test(name)) {
            const owner = name.replace(/(^|\/)_rels\//, '$1').replace(/\.rels$/i, '');
            for (const relation of xml.children) {
                const target = relationTarget(owner, attr(relation, 'Target'));
                if (/^external$/i.test(attr(relation, 'TargetMode') ?? '') || !target || !files.has(target)
                    || /\/(oleObject|control|vbaProject|attachedTemplate)$/i.test(attr(relation, 'Type') ?? '')) {
                    throw new Problem(422, '演示文稿中存在外部链接、活动对象或缺失资源。请另存为独立的 PPTX 后重试。');
                }
            }
        }
        if (/\.svg$/i.test(name)) {
            for (const element of walk(xml)) {
                const href = attr(element, 'href');
                if (['script', 'style', 'foreignObject'].includes(element.name)
                    || (href && !href.startsWith('#'))
                    || Object.values(element.attrs).some(item => /^on/i.test(item.local) || /url\(\s*[^#]/i.test(item.value))) {
                    throw new Problem(422, '演示文稿包含非静态 SVG。请将相关图片改为本地 PNG 后重试。');
                }
            }
        }
    }
}
function slideNumbers(files) {
    const name = 'ppt/presentation.xml';
    const root = readXml(files.get(name));
    const presentation = child(root, 'sldIdLst');
    if (root.name !== 'presentation' || !/\/presentationml\/(2006\/)?main$/.test(root.ns) || !presentation) {
        throw new Problem(422, '文件不是有效的 PPTX 演示文稿');
    }
    const ids = presentation.children.filter(item => item.name === 'sldId');
    if (!ids.length || ids.length > maxSlides)
        throw new Problem(422, '演示文稿需包含 1–80 张幻灯片');
    const links = relations(files, name);
    const visible = [];
    ids.forEach((item, index) => {
        const path = links.get(attr(item, 'id', true) ?? '');
        if (!path?.startsWith('ppt/slides/'))
            throw new Problem(422, '演示文稿缺少幻灯片内容');
        const slide = readXml(files.get(path));
        if (!/^(0|false|off)$/i.test(attr(slide, 'show') ?? ''))
            visible.push(index + 1);
    });
    if (!visible.length)
        throw new Problem(422, '演示文稿没有可见幻灯片');
    const dimensions = child(root, 'sldSz');
    const width = Number(attr(dimensions, 'cx'));
    const height = Number(attr(dimensions, 'cy'));
    const ratio = width / height;
    if (!Number.isFinite(ratio) || ratio < 0.15 || ratio > 7)
        throw new Problem(422, 'PPT 页面尺寸不受支持');
    return { visible, hidden: ids.length - visible.length, width: Math.round(1920 * Math.min(1, ratio)) };
}
async function render(data, slides, width, signal) {
    signal.throwIfAborted();
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const worker = new Worker(new URL('./pptWorker.' + extension, import.meta.url), {
        workerData: { data, slides, width },
        resourceLimits: { maxOldGenerationSizeMb: 640 },
    });
    const abort = () => { void worker.terminate(); };
    signal.addEventListener('abort', abort, { once: true });
    try {
        return await new Promise((resolve, reject) => {
            worker.once('message', resolve);
            worker.once('error', reject);
            worker.once('exit', () => reject(signal.aborted ? signal.reason : new Error('PPT renderer exited')));
        });
    }
    finally {
        signal.removeEventListener('abort', abort);
        await worker.terminate();
    }
}
export async function readSlides(files, image, report, signal) {
    const { visible, hidden, width } = slideNumbers(files);
    await validateParts(files, signal);
    const normalized = new JSZip();
    for (const [name, data] of files)
        normalized.file(name, data);
    report('正在本地渲染 ' + visible.length + ' 页');
    const data = await normalized.generateAsync({ type: 'nodebuffer' });
    const output = await render(data, visible, width, signal).catch(error => {
        if (signal.aborted)
            throw signal.reason;
        console.error(error);
        throw new Problem(422, '这份 PPTX 无法在本地渲染，请在原应用另存为常规 PPTX 后重试。');
    });
    if (output.slides.length !== visible.length || output.slides.some((slide, index) => slide.slideNumber !== visible[index])) {
        throw new Problem(422, '部分幻灯片未成功渲染。');
    }
    const pictures = [];
    for (const [index, slide] of output.slides.entries()) {
        signal.throwIfAborted();
        report('正在保存图片 ' + (index + 1) + ' / ' + output.slides.length);
        pictures.push(await image(Buffer.from(slide.png), slide.slideNumber));
    }
    const warnings = [pptWarnings];
    if (hidden)
        warnings.unshift('已跳过 ' + hidden + ' 张隐藏幻灯片。');
    if (output.diagnostics.some(code => code.includes('font')))
        warnings.push('部分字体由当前电脑的可用字体替代。');
    return { pictures, warnings };
}
