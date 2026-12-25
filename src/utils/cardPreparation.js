// Match the category, never the card title or platform address. A card that reuses another
// card's login is checked on every click too: the original may have removed their shared class.
export function isItmcOfficial(card) {
    return Boolean(card?.reusesLogin) || String(card?.category ?? '').normalize('NFKC').replace(/\s+/g, '').toUpperCase() === 'ITMC官方';
}
