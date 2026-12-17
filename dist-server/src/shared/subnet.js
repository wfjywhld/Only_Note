function ipv4Number(value) {
    const parts = value.trim().split('.');
    if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255))
        return undefined;
    return parts.reduce((address, part) => ((address << 8) | Number(part)) >>> 0, 0);
}
export function sharesIpv4Subnet(computer, phone, prefix) {
    const left = ipv4Number(computer);
    const right = ipv4Number(phone);
    if (left === undefined || right === undefined || left === right || !Number.isInteger(prefix) || prefix < 1 || prefix > 32)
        return false;
    const mask = Math.trunc(2 ** 32 - 2 ** (32 - prefix)) >>> 0;
    return (left & mask) === (right & mask);
}
