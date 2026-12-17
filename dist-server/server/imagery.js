import { createRequire } from 'node:module';
import sharp from 'sharp';
import { Problem } from './errors.js';
const require = createRequire(import.meta.url);
let cvTask;
export function opencv() {
    return cvTask ??= Promise.resolve(require('@techstark/opencv-js'));
}
async function pixels(input, limit) {
    return sharp(input, { limitInputPixels: 40_000_000 }).autoOrient()
        .resize({ width: limit, height: limit, fit: 'inside', withoutEnlargement: true })
        .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}
function order(points) {
    const byHeight = [...points].sort((a, b) => a.y - b.y);
    const top = byHeight.slice(0, 2).sort((a, b) => a.x - b.x);
    const bottom = byHeight.slice(2).sort((a, b) => b.x - a.x);
    return [...top, ...bottom];
}
export async function detectCorners(input) {
    const raster = await pixels(input, 900);
    const cv = await opencv();
    const { width, height } = raster.info;
    const source = cv.matFromImageData({ data: new Uint8ClampedArray(raster.data), width, height });
    const gray = new cv.Mat();
    const edges = new cv.Mat();
    const hierarchy = new cv.Mat();
    const contours = new cv.MatVector();
    try {
        cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
        cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0, 0);
        cv.Canny(gray, edges, 35, 110);
        cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
        let best = null;
        let largest = .18 * width * height;
        for (let index = 0; index < contours.size(); index++) {
            const contour = contours.get(index);
            const approximation = new cv.Mat();
            try {
                const area = Math.abs(cv.contourArea(contour));
                if (area <= largest)
                    continue;
                cv.approxPolyDP(contour, approximation, .02 * cv.arcLength(contour, true), true);
                if (approximation.rows !== 4 || !cv.isContourConvex(approximation))
                    continue;
                const coordinates = approximation.data32S;
                best = order(Array.from({ length: 4 }, (_, i) => ({ x: coordinates[i * 2] / width, y: coordinates[i * 2 + 1] / height })));
                largest = area;
            }
            finally {
                approximation.delete();
                contour.delete();
            }
        }
        return best;
    }
    finally {
        source.delete();
        gray.delete();
        edges.delete();
        hierarchy.delete();
        contours.delete();
    }
}
export function parseCorners(value) {
    let points;
    try {
        points = JSON.parse(value ?? '');
    }
    catch { /* malformed geometry */ }
    return validateCorners(points);
}
export function validateCorners(points) {
    if (Array.isArray(points) && points.length === 4 && points.every(point => point && [point.x, point.y].every(coordinate => typeof coordinate === 'number' && coordinate >= 0 && coordinate <= 1)))
        return points;
    throw new Problem(400, '四角坐标无效');
}
export async function correctPerspective(input, corners) {
    const raster = await pixels(input, 3200);
    const cv = await opencv();
    const { width, height } = raster.info;
    const points = corners.map(point => ({ x: point.x * width, y: point.y * height }));
    const sides = points.map((point, i) => Math.hypot(point.x - points[(i + 1) % 4].x, point.y - points[(i + 1) % 4].y));
    const turns = points.map((a, i) => {
        const b = points[(i + 1) % 4];
        const c = points[(i + 2) % 4];
        return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    });
    const w = Math.min(3200, Math.round(Math.max(sides[0], sides[2])));
    const h = Math.min(3200, Math.round(Math.max(sides[1], sides[3])));
    if (w < 32 || h < 32 || turns.some(turn => turn < 50))
        throw new Problem(400, '四角必须围成有效区域');
    const source = cv.matFromImageData({ data: new Uint8ClampedArray(raster.data), width, height });
    const output = new cv.Mat();
    const from = cv.matFromArray(4, 1, cv.CV_32FC2, points.flatMap(p => [p.x, p.y]));
    const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w - 1, 0, w - 1, h - 1, 0, h - 1]);
    const transform = cv.getPerspectiveTransform(from, to);
    try {
        cv.warpPerspective(source, output, transform, new cv.Size(w, h), cv.INTER_CUBIC);
        return await sharp(Buffer.from(output.data), { raw: { width: w, height: h, channels: 4 } }).jpeg({ quality: 92 }).toBuffer();
    }
    finally {
        source.delete();
        output.delete();
        from.delete();
        to.delete();
        transform.delete();
    }
}
