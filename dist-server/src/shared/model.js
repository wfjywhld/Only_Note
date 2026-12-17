export const defaultSettings = {
    font: 'STZhongsong', sizes: [28, 24, 21, 18, 16], columns: 'auto', imageRowHeight: 224,
    headingSizes: [49, 43, 37, 31, 25], highlightColor: 'green',
    theme: 'sage', paper: 'warm', autoScan: true, headingNumbers: true, textLineGap: 5,
};
export const emptyDocument = { type: 'doc', content: [{ type: 'paragraph' }] };
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_OFFICE_BYTES = 40 * 1024 * 1024;
export function nearestLevel(px, sizes) {
    let best = 0;
    for (let i = 1; i < sizes.length; i++) {
        const difference = Math.abs(sizes[i] - px) - Math.abs(sizes[best] - px);
        if (difference < -1e-9 || (Math.abs(difference) < 1e-9 && sizes[i] < sizes[best]))
            best = i;
    }
    return best + 1;
}
