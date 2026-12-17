import { Worker } from 'node:worker_threads';
let worker;
function createWorker() {
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const instance = new Worker(new URL('./ocrWorker.' + extension, import.meta.url), {
        resourceLimits: { maxOldGenerationSizeMb: 640 },
    });
    instance.on('error', () => { if (worker === instance)
        worker = undefined; });
    instance.once('exit', () => { if (worker === instance)
        worker = undefined; });
    return instance;
}
export function recognizeImage(path) {
    const active = worker ??= createWorker();
    return new Promise((resolve, reject) => {
        function detach() {
            clearTimeout(timeout);
            active.off('message', message);
            active.off('error', failed);
            active.off('exit', exited);
        }
        function failed(error) {
            detach();
            if (worker === active)
                worker = undefined;
            void active.terminate();
            reject(error);
        }
        function exited() { failed(new Error('OCR worker exited')); }
        function message(value) {
            if ('error' in value) {
                failed(new Error(value.error));
                return;
            }
            detach();
            active.unref();
            resolve(value.result);
        }
        const timeout = setTimeout(() => failed(new Error('OCR timed out')), 90_000);
        active.ref();
        active.once('message', message);
        active.once('error', failed);
        active.once('exit', exited);
        active.postMessage(path);
    });
}
