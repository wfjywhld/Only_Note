import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { parentPort } from 'node:worker_threads';
import { ONNXPaddleOCR } from 'onnx-ocr-js';
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';
import { opencv } from './imagery.js';
async function initialize() {
    const directory = join(process.cwd(), 'runtime', 'ocr');
    const [cv, detector, recognizer, dictionary] = await Promise.all([
        opencv(), readFile(join(directory, 'det.onnx')), readFile(join(directory, 'rec.onnx')),
        readFile(join(directory, 'ppocrv5_dict.txt'), 'utf8'),
    ]);
    const ocr = new ONNXPaddleOCR({
        use_angle_cls: false, use_space_char: true, limit_side_len: 1280,
        det_db_box_thresh: .45, drop_score: .48, rec_batch_num: 4,
    });
    const cpu = {
        ...ort, InferenceSession: {
            create: (model, settings) => ort.InferenceSession.create(model, {
                ...settings, executionProviders: ['cpu'], intraOpNumThreads: Math.min(4, Math.max(1, availableParallelism() - 1)),
                interOpNumThreads: 1,
            }),
        },
    };
    const engine = await ocr.init({ cv, ort: cpu,
        det_model_array_buffer: detector, rec_model_array_buffer: recognizer,
        rec_char_dict: dictionary.replace(/^\ufeff/, ''), cls_model_array_buffer: new Uint8Array() });
    return { cv, engine };
}
let runtime;
async function readText(path) {
    const { cv, engine } = await (runtime ??= initialize());
    const { data, info } = await sharp(path, { limitInputPixels: 65_000_000 }).autoOrient()
        .resize({ width: 3200, height: 3200, fit: 'inside', withoutEnlargement: true })
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const rgba = cv.matFromImageData({
        data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height,
    });
    const bgr = new cv.Mat();
    try {
        cv.cvtColor(rgba, bgr, cv.COLOR_RGBA2BGR);
        const [boxes, lines] = await engine.execute(bgr, false);
        if (!boxes || !lines)
            return { text: '', words: [] };
        const words = boxes.map((box, index) => {
            const x = Math.min(...box.map(point => point[0]));
            const y = Math.min(...box.map(point => point[1]));
            const width = Math.max(...box.map(point => point[0])) - x;
            const height = Math.max(...box.map(point => point[1])) - y;
            return { text: lines[index][0], x: x / info.width, y: y / info.height, width: width / info.width, height: height / info.height };
        }).filter(line => line.text.trim());
        return { text: words.map(word => word.text).join('\n'), words };
    }
    finally {
        rgba.delete();
        bgr.delete();
    }
}
parentPort.on('message', async (path) => {
    try {
        parentPort.postMessage({ result: await readText(path) });
    }
    catch (error) {
        parentPort.postMessage({ error: String(error) });
    }
});
