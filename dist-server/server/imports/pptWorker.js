import { parentPort, workerData } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { convertPptxToPng } from 'pptx-glimpse';
// The renderer's OpenType backend cannot apply every GSUB lookup.
const require = createRequire(createRequire(import.meta.url).resolve('pptx-glimpse'));
const { Font } = require('opentype.js');
const shape = Font.prototype.stringToGlyphs;
let glyphFallback = false;
Font.prototype.stringToGlyphs = function (text, options) {
    try {
        return shape.call(this, text, options);
    }
    catch (error) {
        if (!(error instanceof Error) || !/^lookupType: \d+ - substFormat: \d+ is not yet supported/.test(error.message))
            throw error;
        glyphFallback = true;
        return Array.from(text, char => this.charToGlyph(char));
    }
};
const { data, slides, width } = workerData;
const fonts = [];
const fontMapping = {};
if (process.platform === 'win32') {
    const folder = join(process.env.SystemRoot ?? 'C:\\Windows', 'Fonts');
    for (const [fontFamily, names] of [
        ['Arial', ['arial.ttf', 'arialbd.ttf', 'ariali.ttf']],
        ['Calibri', ['calibri.ttf', 'calibrib.ttf', 'calibrii.ttf']],
        ['SimHei', ['simhei.ttf']],
    ]) {
        for (const name of names) {
            const bytes = await readFile(join(folder, name)).catch(() => undefined);
            if (bytes)
                fonts.push({ name: fontFamily, data: bytes });
        }
    }
    if (fonts.some(font => font.name === 'SimHei')) {
        for (const family of ['Microsoft YaHei', 'Microsoft YaHei UI', '微软雅黑', '等线', 'DengXian', 'SimSun', '宋体', '黑体', 'Microsoft JhengHei', 'Arial Unicode MS']) {
            fontMapping[family] = 'SimHei';
        }
    }
}
const result = await convertPptxToPng(data, {
    slides, width, fontMapping, ...(fonts.length ? { fonts, skipSystemFonts: true } : {}),
});
parentPort.postMessage({
    slides: result.slides, diagnostics: [...result.diagnostics.map(item => item.code), ...(glyphFallback ? ['font.ligatureFallback'] : [])],
});
