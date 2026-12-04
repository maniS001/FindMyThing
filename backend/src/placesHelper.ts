export interface NearbyPoiCandidate {
    place_id?: string;
    name: string;
    vicinity?: string;
    display_name: string;
    lat: string;
    lon: string;
    distanceKm: number;
    source: string;
    types?: string[];
}

const GENERIC_AREA_ONLY_TYPES = new Set([
    'locality',
    'sublocality',
    'sublocality_level_1',
    'sublocality_level_2',
    'sublocality_level_3',
    'sublocality_level_4',
    'sublocality_level_5',
    'administrative_area_level_1',
    'administrative_area_level_2',
    'administrative_area_level_3',
    'administrative_area_level_4',
    'administrative_area_level_5',
    'country',
    'postal_code',
    'postal_code_prefix',
    'route',
    'neighborhood',
    'colloquial_area',
    'plus_code',
]);

export function calculateDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

export function formatLandmarkPrefix(name: string, distanceKm?: number): string {
    const cleaned = String(name || '')
        .replace(/^(near|beside|opposite(?:\s+to)?|nearby)\s+/i, '')
        .replace(/^["']+|["']+$/g, '')
        .trim();
    if (!cleaned) return '';
    if (typeof distanceKm === 'number' && distanceKm <= 0.035) {
        return `Beside "${cleaned}"`;
    }
    return `Near "${cleaned}"`;
}

function isNamedRegisteredPoi(types?: string[]): boolean {
    if (!Array.isArray(types) || types.length === 0) return true;
    // Accept if it has any concrete POI / business / building type rather than only political/geographic types
    const specificTypes = types.filter(t => t !== 'political' && !GENERIC_AREA_ONLY_TYPES.has(t));
    return specificTypes.length > 0;
}

export function filterAndSortNearbyPois(
    rawResults: any[],
    lat: number,
    lng: number,
    maxDistanceKm = 1.5
): NearbyPoiCandidate[] {
    if (!Array.isArray(rawResults)) return [];
    const seen = new Set<string>();
    const items: NearbyPoiCandidate[] = [];

    for (const p of rawResults) {
        const name = String(p?.name || '').trim();
        const pLat = p?.geometry?.location?.lat;
        const pLon = p?.geometry?.location?.lng;
        if (!name || typeof pLat !== 'number' || typeof pLon !== 'number') continue;
        if (!isNamedRegisteredPoi(p.types)) continue;
        if (seen.has(name.toLowerCase())) continue;

        const dKm = calculateDistanceKm(lat, lng, pLat, pLon);
        if (dKm > maxDistanceKm) continue;
        seen.add(name.toLowerCase());

        const vicinity = String(p.vicinity || p.formatted_address || '').trim();
        const display = vicinity && !vicinity.toLowerCase().startsWith(name.toLowerCase())
            ? `${name}, ${vicinity}`
            : (vicinity || name);

        items.push({
            place_id: p.place_id,
            name,
            vicinity,
            display_name: display,
            lat: String(pLat),
            lon: String(pLon),
            distanceKm: dKm,
            source: 'google',
            types: p.types,
        });
    }

    return items.sort((a, b) => a.distanceKm - b.distanceKm);
}

function getComponent(comps: any[], ...types: string[]): string | undefined {
    if (!Array.isArray(comps)) return undefined;
    for (const t of types) {
        const match = comps.find((c: any) => Array.isArray(c?.types) && c.types.includes(t));
        if (match?.long_name) return String(match.long_name).trim();
    }
    return undefined;
}

function stripLeadingPlusCode(addr: string): string {
    return addr.replace(/^[A-Z0-9]{4,8}\+[A-Z0-9]{2,4},?\s*/i, '').trim();
}

function deduplicateParts(parts: Array<string | undefined | null>): string[] {
    const uniq: string[] = [];
    for (const raw of parts) {
        const p = String(raw || '').trim();
        if (!p) continue;
        const lower = p.toLowerCase();
        if (uniq.some(u => u.toLowerCase() === lower)) continue;
        // Skip broader duplicate if an already-included compound segment contains exact standalone token
        if (uniq.some(u => u.toLowerCase().split(',').map(s => s.trim()).includes(lower))) continue;
        uniq.push(p);
    }
    return uniq;
}

function cleanVicinityForPin(vicinity: string, authoritativePostalCode?: string, dropTokens: string[] = []): string[] {
    if (!vicinity) return [];
    const dropSet = new Set(dropTokens.map(t => t.toLowerCase().trim()).filter(Boolean));
    return vicinity
        .split(',')
        .map(s => stripLeadingPlusCode(s))
        .map(s => s.trim())
        .filter(seg => {
            if (!seg) return false;
            if (authoritativePostalCode && /\b\d{6}\b/.test(seg) && !seg.includes(authoritativePostalCode)) {
                return false;
            }
            if (dropSet.has(seg.toLowerCase())) return false;
            return true;
        });
}

export function resolveGoogleGeocodeAddress(params: {
    geocodeResults: any[];
    nearbyPois: NearbyPoiCandidate[];
    overpassLandmark?: { name: string; vicinity?: string; distanceKm: number } | null;
    lat: number;
    lng: number;
}): { address: string; isExact: boolean; postalCode?: string } | null {
    const { geocodeResults, nearbyPois, overpassLandmark, lat, lng } = params;
    const list = Array.isArray(geocodeResults) ? geocodeResults : [];

    const annotated = list.map((r: any, idx: number) => {
        const loc = r?.geometry?.location;
        const dKm = (typeof loc?.lat === 'number' && typeof loc?.lng === 'number')
            ? calculateDistanceKm(lat, lng, loc.lat, loc.lng)
            : 999;
        const comps = Array.isArray(r?.address_components) ? r.address_components : [];
        const types: string[] = Array.isArray(r?.types) ? r.types : [];
        return {
            raw: r,
            idx,
            dKm,
            types,
            comps,
            formatted: stripLeadingPlusCode(String(r?.formatted_address || '')),
            streetNumber: getComponent(comps, 'street_number'),
            premise: getComponent(comps, 'premise', 'subpremise'),
            route: getComponent(comps, 'route'),
            fineLocality: getComponent(comps, 'sublocality_level_3', 'sublocality_level_2', 'neighborhood'),
            subLocality: getComponent(comps, 'sublocality_level_1'),
            locality: getComponent(comps, 'locality'),
            state: getComponent(comps, 'administrative_area_level_1'),
            postalCode: getComponent(comps, 'postal_code'),
        };
    });

    // 1. Authoritative postal code: exact nearby address > plus_code / postal_code result > closest local result
    const exactCandidates = annotated
        .filter(c =>
            c.dKm <= 0.15 &&
            (c.types.includes('street_address') || c.types.includes('premise') || c.types.includes('subpremise') || Boolean(c.streetNumber))
        )
        .sort((a, b) => a.dKm - b.dKm);

    const postalCandidates = annotated
        .filter(c => c.postalCode)
        .sort((a, b) => a.dKm - b.dKm);

    const plusOrPostalPin = annotated
        .filter(c => c.postalCode && c.dKm <= 2.5 && (c.types.includes('plus_code') || c.types.includes('postal_code')))
        .sort((a, b) => a.dKm - b.dKm);

    const authoritativePostalCode =
        exactCandidates.find(c => c.postalCode)?.postalCode ||
        plusOrPostalPin[0]?.postalCode ||
        postalCandidates[0]?.postalCode;

    // Pick best matching exact candidate (prefer one agreeing with authoritativePostalCode)
    const exactResult =
        exactCandidates.find(c => !authoritativePostalCode || c.postalCode === authoritativePostalCode) ||
        exactCandidates[0];

    // Pick best local area hierarchy (prefer non-route or postal-consistent results within 2.5 km)
    const localPool = annotated
        .filter(c => c.dKm <= 2.5 || c.types.includes('postal_code') || c.types.includes('plus_code'))
        .sort((a, b) => a.dKm - b.dKm);

    const pickAreaField = (getter: (c: typeof annotated[number]) => string | undefined): string | undefined => {
        if (authoritativePostalCode) {
            const matched = localPool.find(c => c.postalCode === authoritativePostalCode && getter(c));
            if (matched) return getter(matched);
        }
        const candidate = localPool.find(c => getter(c)) || annotated.find(c => getter(c));
        return candidate ? getter(candidate) : undefined;
    };

    const bestRoute = pickAreaField(c => (!c.types.includes('route') || c.dKm <= 1.2) ? c.route : undefined);
    const fineLocality = pickAreaField(c => c.fineLocality);
    const subLocality = pickAreaField(c => c.subLocality);
    const locality = pickAreaField(c => c.locality);
    const state = pickAreaField(c => c.state);

    // 2. If exact physical street/building address exists, return it with verified pincode & fine locality
    if (exactResult && exactResult.formatted) {
        let formatted = exactResult.formatted;
        if (fineLocality && !formatted.toLowerCase().includes(fineLocality.toLowerCase())) {
            formatted = `${fineLocality}, ${formatted}`;
        }
        if (authoritativePostalCode) {
            const existingPinMatch = formatted.match(/\b\d{6}\b/);
            if (existingPinMatch && existingPinMatch[0] !== authoritativePostalCode) {
                formatted = formatted.replace(/\b\d{6}\b/, authoritativePostalCode);
            } else if (!existingPinMatch) {
                formatted = `${formatted}, ${authoritativePostalCode}`;
            }
        }
        return { address: formatted, isExact: true, postalCode: authoritativePostalCode };
    }

    // 3. No exact street-number/building address: resolve nearest registered landmark + accurate area/pincode
    const sortedPois = [...(nearbyPois || [])].sort((a, b) => a.distanceKm - b.distanceKm);
    const topPoi = sortedPois[0] || (overpassLandmark && overpassLandmark.distanceKm <= 1.5
        ? { name: overpassLandmark.name, vicinity: overpassLandmark.vicinity || '', distanceKm: overpassLandmark.distanceKm }
        : null);

    if (topPoi && topPoi.name) {
        const prefix = formatLandmarkPrefix(topPoi.name, topPoi.distanceKm);
        const vicinitySegments = cleanVicinityForPin(
            topPoi.vicinity || '',
            authoritativePostalCode,
            [topPoi.name]
        );
        const parts = deduplicateParts([
            prefix,
            bestRoute || vicinitySegments[0],
            ...(vicinitySegments.slice(bestRoute ? 0 : 1, 2)),
            fineLocality,
            subLocality,
            locality,
            state,
            authoritativePostalCode,
        ]);
        if (parts.length > 0) {
            return { address: parts.join(', '), isExact: false, postalCode: authoritativePostalCode };
        }
    }

    // 4. Fallback if neither exact address nor registered POI was available
    const fallbackParts = deduplicateParts([
        bestRoute,
        fineLocality,
        subLocality,
        locality,
        state,
        authoritativePostalCode,
    ]);
    if (fallbackParts.length > 0) {
        return { address: fallbackParts.join(', '), isExact: false, postalCode: authoritativePostalCode };
    }

    const generic = annotated.find(c => !c.types.includes('plus_code') && c.formatted) || annotated[0];
    if (generic?.formatted) {
        let formatted = generic.formatted;
        if (authoritativePostalCode) {
            const existingPinMatch = formatted.match(/\b\d{6}\b/);
            if (existingPinMatch && existingPinMatch[0] !== authoritativePostalCode) {
                formatted = formatted.replace(/\b\d{6}\b/, authoritativePostalCode);
            } else if (!existingPinMatch) {
                formatted = `${formatted}, ${authoritativePostalCode}`;
            }
        }
        return { address: formatted, isExact: false, postalCode: authoritativePostalCode };
    }

    return null;
}

export function resolveOsmGeocodeAddress(params: {
    nomData: any;
    overpassLandmark?: { name: string; vicinity?: string; distanceKm: number } | null;
}): { address: string; isExact: boolean } | null {
    const { nomData, overpassLandmark } = params;
    const a = nomData?.address;
    const ovPrefix = overpassLandmark ? formatLandmarkPrefix(overpassLandmark.name, overpassLandmark.distanceKm) : '';

    if (a) {
        const directPoi = nomData.name || a.amenity || a.building || a.shop || a.place;
        const hasHouseNumber = Boolean(a.house_number && (a.road || a.street));
        const streetLine = hasHouseNumber ? `${a.house_number}, ${a.road || a.street}` : (a.road || a.street);
        const isExact = Boolean(directPoi || hasHouseNumber);

        const parts = deduplicateParts([
            directPoi || ovPrefix,
            streetLine,
            a.neighbourhood || a.quarter || a.residential,
            a.suburb || a.village,
            a.city_district,
            a.town || a.city || a.county,
            a.state,
            a.postcode,
        ]);
        if (parts.length >= 2) {
            return { address: parts.join(', '), isExact };
        }
        if (nomData.display_name) {
            const addr = !isExact && ovPrefix ? `${ovPrefix}, ${nomData.display_name}` : String(nomData.display_name);
            return { address: addr, isExact };
        }
    }

    if (overpassLandmark) {
        const addr = overpassLandmark.vicinity ? `${ovPrefix}, ${overpassLandmark.vicinity}` : ovPrefix;
        return { address: addr, isExact: false };
    }

    return null;
}
