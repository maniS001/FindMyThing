import type { Item } from '../store';

let cachedKey = '';
let cachedItems: Item[] | null = null;

export function setPrefetchedSearchResults(key: string, items: Item[]) {
    cachedKey = key;
    cachedItems = items;
}

export function consumePrefetchedSearchResults(key: string): Item[] | null {
    if (cachedKey === key && cachedItems) {
        const out = cachedItems;
        cachedKey = '';
        cachedItems = null;
        return out;
    }
    return null;
}
