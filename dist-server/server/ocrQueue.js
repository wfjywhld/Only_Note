import { Problem } from './errors.js';
import { recognizeImage } from './ocrEngine.js';
export class OcrQueue {
    jobs = new Map();
    waiting = [];
    busy = false;
    get(id) { return this.jobs.get(id) ?? { status: 'idle' }; }
    enqueue(id, path) {
        const current = this.get(id);
        if (current.status !== 'idle' && current.status !== 'failed')
            return current;
        if (this.waiting.length >= 50)
            throw new Problem(429, '已有 50 张照片待识别');
        if (this.jobs.size >= 120) {
            const finished = [...this.jobs].find(([, job]) => job.status === 'done' || job.status === 'failed');
            if (finished)
                this.jobs.delete(finished[0]);
        }
        this.jobs.set(id, { status: 'queued' });
        this.waiting.push({ id, path });
        void this.run();
        return this.get(id);
    }
    async run() {
        if (this.busy)
            return;
        this.busy = true;
        try {
            for (let item = this.waiting.shift(); item; item = this.waiting.shift()) {
                this.jobs.set(item.id, { status: 'running' });
                try {
                    const result = await recognizeImage(item.path);
                    this.jobs.set(item.id, { status: 'done', result });
                }
                catch (error) {
                    console.error('OCR failed', error);
                    this.jobs.set(item.id, { status: 'failed' });
                }
            }
        }
        finally {
            this.busy = false;
        }
    }
}
