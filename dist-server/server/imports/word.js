import { randomUUID } from 'node:crypto';
import { nearestLevel } from '../../src/shared/model.js';
import { Problem } from '../errors.js';
import { attr, child, readXml, relations, walk } from './package.js';
const isPicture = (piece) => typeof piece.assetId === 'string';
const word = (node) => /\/wordprocessingml\/(2006\/)?main$/.test(node.ns);
const enabled = (value) => !/^(0|false|off|none|noHighlight)$/i.test(value ?? '');
function properties(node) {
    const style = {};
    const size = Number(attr(child(node, 'sz') ?? child(node, 'szCs'), 'val'));
    if (Number.isFinite(size) && size > 0)
        style.size = size * 2 / 3;
    for (const [xml, field] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline'], ['highlight', 'highlight']]) {
        const element = child(node, xml);
        if (element)
            style[field] = enabled(attr(element, 'val'));
    }
    return style;
}
function headingLevel(node) {
    const value = attr(child(node, 'outlineLvl'), 'val');
    return value && /^[0-4]$/.test(value) ? Number(value) + 1 : undefined;
}
export async function readWord(files, settings, image, signal) {
    const root = readXml(files.get('word/document.xml'));
    const body = child(root, 'body');
    if (root.name !== 'document' || !word(root) || !body)
        throw new Problem(422, '文件不是有效的 DOCX 正文');
    const stylesXml = files.get('word/styles.xml');
    const definitions = stylesXml ? readXml(stylesXml) : undefined;
    const styles = new Map();
    const warnings = new Set();
    let defaultParagraph;
    let defaultCharacter;
    for (const element of definitions?.children ?? []) {
        const id = attr(element, 'styleId');
        if (element.name !== 'style' || !id)
            continue;
        styles.set(id, element);
        if (/^(1|true|on)$/i.test(attr(element, 'default') ?? '')) {
            if (attr(element, 'type') === 'paragraph')
                defaultParagraph = id;
            if (attr(element, 'type') === 'character')
                defaultCharacter = id;
        }
    }
    const docDefaults = properties(child(child(child(definitions, 'docDefaults'), 'rPrDefault'), 'rPr'));
    function styleChain(id) {
        const chain = [];
        const seen = new Set();
        while (id && styles.has(id)) {
            if (seen.has(id) || seen.size >= 64) {
                warnings.add('已忽略循环或过长的 Word 样式继承。');
                break;
            }
            seen.add(id);
            const definition = styles.get(id);
            chain.unshift(definition);
            id = attr(child(definition, 'basedOn'), 'val');
        }
        return chain;
    }
    const images = relations(files, 'word/document.xml');
    if ([...files.keys()].some(name => /^word\/(header|footer)\d*\.xml$/.test(name)))
        warnings.add('已略过页眉和页脚。');
    let imageCount = 0;
    async function paragraph(node) {
        const pPr = child(node, 'pPr');
        const id = attr(child(pPr, 'pStyle'), 'val') ?? defaultParagraph;
        const chain = styleChain(id);
        const headingMatch = /^heading\s*([1-5])$/i.exec(id ?? '') ??
            chain.slice().reverse().map(style => /^(?:heading\s*|标题\s*)([1-5])$/i.exec(attr(child(style, 'name'), 'val') ?? '')).find(Boolean);
        const heading = headingLevel(pPr) ?? chain.slice().reverse().map(style => headingLevel(child(style, 'pPr'))).find(Boolean)
            ?? (headingMatch ? Number(headingMatch[1]) : undefined);
        if (child(pPr, 'numPr'))
            warnings.add('列表已线性化为正文。');
        const base = Object.assign({}, docDefaults, ...chain.map(style => properties(child(style, 'rPr'))));
        const pieces = [];
        async function readElements(nodes) {
            for (const element of nodes) {
                signal?.throwIfAborted();
                if (element.name === 'txbxContent' || element.name === 'oMath' || element.name === 'oMathPara' || element.name === 'object') {
                    warnings.add('已略过文本框、公式或嵌入对象。');
                    continue;
                }
                if (element.name === 'del' || element.name === 'moveFrom')
                    continue;
                if (element.name === 'AlternateContent') {
                    await readElements((child(element, 'Choice') ?? child(element, 'Fallback'))?.children ?? []);
                }
                else if (element.name === 'r' && word(element)) {
                    const rPr = child(element, 'rPr');
                    const runStyle = attr(child(rPr, 'rStyle'), 'val') ?? defaultCharacter;
                    const format = Object.assign({}, base, ...styleChain(runStyle).map(style => properties(child(style, 'rPr'))), properties(rPr));
                    const marks = [];
                    if (format.size !== undefined)
                        marks.push({ type: 'sizeLevel', attrs: { level: nearestLevel(format.size, settings.sizes) } });
                    if (format.bold)
                        marks.push({ type: 'bold' });
                    if (format.italic)
                        marks.push({ type: 'italic' });
                    if (format.underline)
                        marks.push({ type: 'underline' });
                    if (format.highlight)
                        marks.push({ type: 'highlight', attrs: { color: '#f7e78e' } });
                    for (const token of element.children) {
                        if (token.name === 't' && word(token) && token.text)
                            pieces.push({ type: 'text', text: token.text, marks });
                        if (token.name === 'tab')
                            pieces.push({ type: 'text', text: '\t', marks });
                        if (token.name === 'br' || token.name === 'cr')
                            pieces.push({ type: 'hardBreak' });
                        if (!['drawing', 'pict', 'AlternateContent'].includes(token.name))
                            continue;
                        for (const item of walk(token)) {
                            if (item.name === 'anchor')
                                warnings.add('浮动图片已按锚点顺序排列。');
                            if (item.name === 'txbxContent')
                                warnings.add('已略过浮动文本框。');
                            if (item.name !== 'blip' && item.name !== 'imagedata')
                                continue;
                            const id = attr(item, 'embed', true) ?? attr(item, 'id', true);
                            const path = id ? images.get(id) : undefined;
                            const data = path?.startsWith('word/media/') ? files.get(path) : undefined;
                            if (!data) {
                                warnings.add('已略过外链或缺失的图片。');
                                continue;
                            }
                            if (++imageCount > 120)
                                throw new Problem(413, 'Word 图片数量超过 120 张');
                            try {
                                pieces.push(await image(data));
                            }
                            catch (failure) {
                                if (!(failure instanceof Problem) || failure.status !== 415)
                                    throw failure;
                                warnings.add('已略过不能解码的图片或非 JPEG、PNG、WebP 图片。');
                            }
                        }
                    }
                }
                else if (element.name !== 'pPr') {
                    if (element.name === 'hyperlink')
                        warnings.add('超链接仅保留可见文字。');
                    await readElements(element.children);
                }
            }
        }
        await readElements(node.children);
        const output = [];
        let line = [];
        const flush = () => {
            const type = heading && output.length === 0 ? 'heading' : 'paragraph';
            const block = { type };
            if (type === 'heading')
                block.attrs = { level: heading };
            if (line.length)
                block.content = line;
            output.push(block);
            line = [];
        };
        for (const piece of pieces) {
            if (isPicture(piece)) {
                if (line.length)
                    flush();
                addGroup(output, piece);
            }
            else
                line.push(piece);
        }
        if (line.length || !output.length)
            flush();
        return output;
    }
    const blocks = [];
    for (const node of body.children) {
        signal?.throwIfAborted();
        if (node.name === 'p')
            mergeBlocks(blocks, await paragraph(node));
        else if (node.name === 'tbl') {
            const cells = node.children.filter(row => row.name === 'tr').map(row => row.children.filter(cell => cell.name === 'tc'));
            const ordinary = cells.length > 0 && cells[0].length > 0 && cells.every(row => row.length === cells[0].length)
                && ![...walk(node)].some(item => ['gridSpan', 'vMerge', 'drawing', 'pict'].includes(item.name) || (item.name === 'tbl' && item !== node));
            if (ordinary) {
                const rows = [];
                for (const row of cells) {
                    const columns = [];
                    for (const cell of row) {
                        const lines = [];
                        for (const p of cell.children.filter(item => item.name === 'p'))
                            lines.push(...await paragraph(p));
                        columns.push({ type: 'tableCell', content: lines.length ? lines : [{ type: 'paragraph' }] });
                    }
                    rows.push({ type: 'tableRow', content: columns });
                }
                blocks.push({ type: 'table', content: rows });
            }
            else {
                warnings.add('复杂表格已按单元格顺序线性化。');
                for (const item of walk(node))
                    if (item.name === 'p')
                        mergeBlocks(blocks, await paragraph(item));
            }
        }
        else if (node.name === 'sdt') {
            for (const item of child(node, 'sdtContent')?.children ?? [])
                if (item.name === 'p')
                    mergeBlocks(blocks, await paragraph(item));
            warnings.add('内容控件已转换为普通文字。');
        }
        else if (node.name !== 'sectPr')
            warnings.add('已略过无法转换的 Word 布局元素。');
    }
    if (!blocks.length || !blocks.some(block => block.type !== 'paragraph' || block.content?.length)) {
        throw new Problem(422, 'Word 文件中没有可导入的内容');
    }
    if (blocks.at(-1)?.type === 'imageGroup')
        blocks.push({ type: 'paragraph' });
    return { content: { type: 'doc', content: blocks }, warnings: [...warnings] };
}
function addGroup(blocks, picture) {
    if (blocks.at(-1)?.type === 'imageGroup')
        blocks.at(-1).attrs.pictures.push(picture);
    else
        blocks.push({ type: 'imageGroup', attrs: { blockId: randomUUID(), pictures: [picture] } });
}
function mergeBlocks(target, blocks) {
    for (const block of blocks) {
        if (block.type === 'imageGroup')
            for (const picture of block.attrs.pictures)
                addGroup(target, picture);
        else
            target.push(block);
    }
}
