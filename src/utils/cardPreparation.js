// Match the category, never the card title or platform address.
export function isItmcOfficial(card) {
    return String(card?.category ?? '').normalize('NFKC').replace(/\s+/g, '').toUpperCase() === 'ITMC官方';
}
