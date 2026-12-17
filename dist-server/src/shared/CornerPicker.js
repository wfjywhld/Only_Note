import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
export const initialCorners = [{ x: .08, y: .08 }, { x: .92, y: .08 }, { x: .92, y: .92 }, { x: .08, y: .92 }];
const clamp = (n) => Math.min(1, Math.max(0, n));
export function CornerPicker({ src, corners, disabled, onChange }) {
    function move(index, x, y) {
        onChange(corners.map((point, i) => i === index ? { x: clamp(x), y: clamp(y) } : point));
    }
    return _jsxs("div", { className: "scan-photo", children: [_jsx("img", { src: src, alt: "\u5F85\u6821\u6B63\u7684\u7167\u7247", draggable: false }), _jsx("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true", children: _jsx("polygon", { points: corners.map(point => point.x * 100 + ',' + point.y * 100).join(' ') }) }), corners.map((point, index) => _jsx("button", { type: "button", style: { left: point.x * 100 + '%', top: point.y * 100 + '%' }, "aria-label": '调整第 ' + (index + 1) + ' 个角点', disabled: disabled, onPointerDown: event => event.currentTarget.setPointerCapture(event.pointerId), onPointerMove: event => {
                    const button = event.currentTarget;
                    if (!button.hasPointerCapture(event.pointerId))
                        return;
                    const box = button.parentElement.getBoundingClientRect();
                    move(index, (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
                }, onKeyDown: event => {
                    const step = event.shiftKey ? .05 : .01;
                    const x = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
                    const y = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
                    if (!x && !y)
                        return;
                    event.preventDefault();
                    move(index, point.x + x * step, point.y + y * step);
                } }, index))] });
}
