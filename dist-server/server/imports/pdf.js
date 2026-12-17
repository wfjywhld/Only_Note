import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { nearestLevel } from '../../src/shared/model.js';
import { Problem } from '../errors.js';
const require = createRequire(import.meta.url);
const directory = dirname(require.resolve('pdfjs-dist/package.json'));
const folder = (name) => join(directory, name).replaceAll('\\', '/') + '/';
export async function readPdf(data, settings, image, report, signal) {
    if (!data.subarray(0, 1024).includes(Buffer.from('%PDF-')))
        throw new Problem(422, '文件不是可读取的 PDF');
    const { getDocument, AnnotationMode } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const loading = getDocument({
        data: new Uint8Array(data), stopAtErrors: true, useSystemFonts: false,
        cMapUrl: folder('cmaps'), cMapPacked: true, standardFontDataUrl: folder('standard_fonts'),
        wasmUrl: folder('wasm'), maxImageSize: 24_000_000,
    });
    const abort = () => { void loading.destroy().catch(() => undefined); };
    signal.addEventListener('abort', abort, { once: true });
    const blocks = [];
    const warnings = [];
    let scanned = 0;
    try {
        signal.throwIfAborted();
        const pdf = await loading.promise;
        if (pdf.numPages > 80 || pdf.numPages < 1)
            throw new Problem(422, 'PDF 最多支持 80 页');
        for (let i = 1; i <= pdf.numPages; i++) {
            signal.throwIfAborted();
            report('正在读取 PDF 第 ' + i + ' / ' + pdf.numPages + ' 页');
            const page = await pdf.getPage(i);
            try {
                const text = await page.getTextContent();
                const words = text.items.flatMap(item => 'str' in item && item.str.trim() ? [item] : []);
                if (words.length) {
                    let line = [];
                    let lastY;
                    let lineEnded = false;
                    function finishLine() {
                        if (line.length)
                            blocks.push({ type: 'paragraph', content: line });
                        line = [];
                    }
                    for (const word of words) {
                        const y = word.transform[5];
                        if (lineEnded || lastY !== undefined && Math.abs(lastY - y) > Math.max(2, (word.height || 8) / 3))
                            finishLine();
                        const font = text.styles[word.fontName]?.fontFamily ?? '';
                        const size = Math.hypot(word.transform[2], word.transform[3]) || word.height || 12;
                        const marks = [{ type: 'sizeLevel', attrs: { level: nearestLevel(size * 4 / 3, settings.sizes) } }];
                        if (/serif/i.test(font) && /bold/i.test(word.fontName + font))
                            marks.push({ type: 'bold' });
                        line.push({ type: 'text', text: (line.length && !/^[\s\u3000-\u9fff]/u.test(word.str) ? ' ' : '') + word.str, marks });
                        lastY = y;
                        lineEnded = word.hasEOL;
                    }
                    finishLine();
                }
                else {
                    const base = page.getViewport({ scale: 1 });
                    if (Math.min(base.width, base.height) < 1)
                        throw new Problem(422, 'PDF 页面尺寸无效');
                    const viewport = page.getViewport({ scale: 1440 / Math.max(base.width, base.height) });
                    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
                    try {
                        await page.render({ canvas: null, canvasContext: canvas.getContext('2d'),
                            viewport, annotationMode: AnnotationMode.DISABLE }).promise;
                        const picture = await image(canvas.toBuffer('image/png'), i);
                        blocks.push({ type: 'imageGroup', attrs: { blockId: randomUUID(), pictures: [picture] } });
                        scanned++;
                    }
                    finally {
                        canvas.width = 1;
                        canvas.height = 1;
                    }
                }
            }
            finally {
                page.cleanup();
            }
        }
    }
    catch (error) {
        if (signal.aborted)
            throw signal.reason;
        if (error instanceof Problem)
            throw error;
        throw new Problem(422, 'PDF 已加密、损坏或包含无法读取的页面');
    }
    finally {
        signal.removeEventListener('abort', abort);
        await loading.destroy().catch(() => undefined);
    }
    if (scanned)
        warnings.push(scanned + ' 张无文字层的页面已保留为整页图，可在放大后识别文字。');
    warnings.push('PDF 文本按文档读取顺序导入，复杂分栏、图表和版式可能有差异。');
    return { content: { type: 'doc', content: blocks }, warnings };
}
