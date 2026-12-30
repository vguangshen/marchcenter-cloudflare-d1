export function ssoCards(links, url) {
    if (!url) return [];
    return links.filter(link => ['java', 'net'].includes(link.ssoMethod)
        && externalAddress(link.url || '')?.href === url.href);
}

export function externalAddress(value) {
    const input = value.trim();
    if (!/^https?:\/\/[^/\\\s]/i.test(input)) return null;
    try {
        const url = new URL(input);
        return url.username || url.password ? null : url;
    } catch { return null; }
}

export function matchingLoginTargets(links, url, account) {
    if (!url || !account.trim()) return [];
    return testLoginTargets(links, url.href).filter(({ link }) =>
        link.adminEntryUsername === account.trim() && new URL(link.url).href === url.href);
}

export function testLoginTargets(links, query) {
    const term = query.trim().toLowerCase();
    let target;
    if (/^https?:\/\//i.test(term)) {
        try { target = new URL(query.trim()); } catch { return []; }
    }
    return links.flatMap(link => {
        if (!['java', 'net'].includes(link.ssoMethod) || Number(link.adminEntryEnabled) !== 1
            || !link.hasAdminEntryPassword || !link.adminEntryUsername) return [];
        let url;
        try { url = new URL(link.url); } catch { return []; }
        if (!['http:', 'https:'].includes(url.protocol)) return [];
        const address = url.origin + url.pathname;
        if (target) {
            const path = target.pathname.replace(/\/+$/, '');
            if (url.origin !== target.origin || !(url.pathname + '/').startsWith(path + '/')) return [];
        } else if (![link.title, address, link.adminEntryUsername].some(value => value?.toLowerCase().includes(term))) return [];
        return [{ link, address }];
    });
}
