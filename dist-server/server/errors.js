export class Problem extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
export function requireValue(value, message = '找不到指定记录') {
    if (value === undefined)
        throw new Problem(404, message);
    return value;
}
export function titleOf(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 120) {
        throw new Problem(400, '名称需要 1–120 个字符');
    }
    return value.trim();
}
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
