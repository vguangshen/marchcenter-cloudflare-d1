import { normalizePlatformKey } from './paasV2Platforms';

const order = (a, b) => (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER);

export function compareAgentTasks(a, b) {
    return order(a.agentSortOrder, b.agentSortOrder)
        || order(a.agentModule?.taskOrder, b.agentModule?.taskOrder)
        || String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN');
}

export function inAgentGroup(item, group) {
    if (item.ssoMethod !== 'paasV2') return false;
    if (group.custom) return item.agentGroupId === group.id;
    return !item.agentGroupId && normalizePlatformKey(item.agentDisplayPlatform || item.paasV2SoftwareUnique || item.softwareUnique || 'PT04') === normalizePlatformKey(group.key);
}

// Reuse the visible slots, leaving other pages, search results and modules in place.
export function reorderAgentTasks(links, group, visible, id, anchor, after) {
    if (!visible.includes(id) || !visible.includes(anchor) || id === anchor) return null;
    const moved = visible.filter(value => value !== id);
    moved.splice(moved.indexOf(anchor) + Number(after), 0, id);
    if (moved.every((value, i) => value === visible[i])) return null;

    const tasks = links.filter(item => inAgentGroup(item, group));
    if (group.custom) tasks.sort((a, b) => order(a.agentSortOrder, b.agentSortOrder));
    else tasks.sort(compareAgentTasks);
    const slots = new Set(visible);
    let index = 0;
    const cards = tasks.map(item => slots.has(item.id) ? moved[index++] : item.id);
    return index === visible.length ? { cards, tasks } : null;
}
