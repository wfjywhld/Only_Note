function chineseNumber(value) {
    const digits = '零一二三四五六七八九';
    const units = ['', '十', '百', '千'];
    if (value >= 10_000) {
        const rest = value % 10_000;
        return chineseNumber(Math.floor(value / 10_000)) + '万' + (rest ? (rest < 1000 ? '零' : '') + chineseNumber(rest) : '');
    }
    let number = '';
    let zero = false;
    for (let cursor = 3; cursor >= 0; cursor--) {
        const digit = Math.floor(value / 10 ** cursor) % 10;
        if (!digit) {
            zero ||= !!number;
            continue;
        }
        if (zero)
            number += digits[0];
        number += (digit === 1 && cursor === 1 && !number ? '' : digits[digit]) + units[cursor];
        zero = false;
    }
    return number;
}
export function headingLabels(levels) {
    const counts = [0, 0, 0, 0, 0, 0];
    return levels.map(level => {
        const count = ++counts[level];
        counts.fill(0, level + 1);
        return ['', chineseNumber(count) + '、', count + '.', '（' + count + '）', '【' + count + '】', '<' + count + '>'][level];
    });
}
