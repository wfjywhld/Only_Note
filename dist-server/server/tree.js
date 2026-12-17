import { Problem, requireValue } from './errors.js';
function items(state, parent) {
    return [
        ...Object.values(state.notebooks).filter(folder => folder.parentId === parent).map(item => ({ kind: 'folder', id: item.id, order: item.order })),
        ...Object.values(state.notes).filter(note => note.notebookId === parent).map(item => ({ kind: 'note', id: item.id, order: item.order })),
    ].sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
}
export function moveTreeItem(state, move) {
    const source = requireValue(move.item.kind === 'folder' ? state.notebooks[move.item.id] : state.notes[move.item.id]);
    const sourceParent = 'notebookId' in source ? source.notebookId : source.parentId;
    const after = move.afterId ? requireValue(state.notes[move.afterId], '目标笔记不存在') : undefined;
    const destinationId = after?.notebookId ?? move.parentId;
    if (after?.id === source.id)
        return;
    if (destinationId)
        requireValue(state.notebooks[destinationId], '目标文件夹不存在');
    if ('notebookId' in source && !destinationId)
        throw new Problem(400, '笔记必须放在文件夹内');
    if (!('notebookId' in source)) {
        let ancestry = 0;
        for (let parent = destinationId; parent; parent = state.notebooks[parent].parentId) {
            if (parent === source.id)
                throw new Problem(400, '不能移到自身或下级文件夹');
            ancestry++;
        }
        function depth(id) {
            const children = Object.values(state.notebooks).filter(folder => folder.parentId === id);
            return children.length ? 1 + Math.max(...children.map(child => depth(child.id))) : 1;
        }
        if (ancestry + depth(source.id) > 3)
            throw new Problem(400, '文件夹最多三层');
    }
    const next = items(state, destinationId).filter(item => item.id !== source.id);
    const index = after ? next.findIndex(item => item.id === after.id) + 1 : 0;
    next.splice(index, 0, move.item);
    if ('notebookId' in source)
        source.notebookId = destinationId;
    else
        source.parentId = destinationId;
    const applyOrder = (entries) => entries.forEach((item, i) => {
        const entry = item.kind === 'folder' ? state.notebooks[item.id] : state.notes[item.id];
        entry.order = i;
    });
    applyOrder(next);
    if (sourceParent !== destinationId)
        applyOrder(items(state, sourceParent));
}
