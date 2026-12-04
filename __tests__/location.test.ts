import {
    filterAndSortNearbyPois,
    formatLandmarkPrefix,
    resolveGoogleGeocodeAddress,
    resolveOsmGeocodeAddress,
} from '../backend/src/placesHelper';

/**
 * Location and Proximity Test Suite
 * Tests Haversine distance, boundary filtering, and reverse geocoding formatting.
 */

// Haversine formula implementation matching LocationPicker
function getDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // Earth's radius in km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function formatAddressParts(parts: {
    landmark?: string;
    road?: string;
    subLocality?: string;
    town?: string;
    district?: string;
    postcode?: string;
}): string {
    const list = [
        parts.landmark,
        parts.road,
        parts.subLocality,
        parts.town,
        parts.district,
        parts.postcode
    ].filter(Boolean);

    const unique: string[] = [];
    for (const p of list) {
        if (!unique.includes(p!)) unique.push(p!);
    }
    return unique.join(', ');
}

describe('Location & Proximity Calculation', () => {
    const chidambaram = { lat: 11.3992, lon: 79.6935 };
    const kumaramangalam = { lat: 11.4120, lon: 79.6810 };
    const cuddalore = { lat: 11.7480, lon: 79.7714 };
    const chennai = { lat: 13.0827, lon: 80.2707 };

    test('should return 0 km for identical coordinates', () => {
        const dist = getDistanceKm(chidambaram.lat, chidambaram.lon, chidambaram.lat, chidambaram.lon);
        expect(dist).toBe(0);
    });

    test('should accurately calculate nearby village distance (< 5 km)', () => {
        const dist = getDistanceKm(chidambaram.lat, chidambaram.lon, kumaramangalam.lat, kumaramangalam.lon);
        expect(dist).toBeGreaterThan(0.5);
        expect(dist).toBeLessThan(5.0);
    });

    test('should properly identify places within 50 km radius', () => {
        const distToCuddalore = getDistanceKm(chidambaram.lat, chidambaram.lon, cuddalore.lat, cuddalore.lon);
        // Cuddalore is approximately 40-45 km from Chidambaram
        expect(distToCuddalore).toBeLessThanOrEqual(50);
        expect(distToCuddalore).toBeGreaterThan(30);
    });

    test('should properly filter out places outside 50 km radius', () => {
        const distToChennai = getDistanceKm(chidambaram.lat, chidambaram.lon, chennai.lat, chennai.lon);
        // Chennai is approximately ~190-200 km from Chidambaram
        expect(distToChennai).toBeGreaterThan(50);
        expect(distToChennai).toBeGreaterThan(150);
    });
});

describe('Address Formatting and Deduplication', () => {
    test('should combine all address components without duplicates', () => {
        const formatted = formatAddressParts({
            landmark: 'Thillai Nataraja Temple',
            road: 'South Car Street',
            town: 'Chidambaram',
            district: 'Cuddalore',
            postcode: '608001'
        });

        expect(formatted).toBe('Thillai Nataraja Temple, South Car Street, Chidambaram, Cuddalore, 608001');
    });

    test('should remove duplicate strings if town and district are identical', () => {
        const formatted = formatAddressParts({
            road: 'Main Road',
            town: 'Chidambaram',
            district: 'Chidambaram',
            postcode: '608002'
        });

        expect(formatted).toBe('Main Road, Chidambaram, 608002');
    });

    test('should gracefully handle empty or undefined parts', () => {
        const formatted = formatAddressParts({
            town: 'Chidambaram',
            postcode: '608002'
        });

        expect(formatted).toBe('Chidambaram, 608002');
    });
});

describe('Reverse Geocoding Pincode & Nearby Landmark Resolution', () => {
    const lat = 13.1055;
    const lng = 80.2495;

    test('formats Beside when <= 35m and Near when farther', () => {
        expect(formatLandmarkPrefix('Arun Bakery', 0.02)).toBe('Beside "Arun Bakery"');
        expect(formatLandmarkPrefix('Nearby Arun Bakery', 0.12)).toBe('Near "Arun Bakery"');
    });

    test('filters political area entries and sorts nearest registered POI first', () => {
        const pois = filterAndSortNearbyPois(
            [
                {
                    name: 'Chennai',
                    types: ['locality', 'political'],
                    geometry: { location: { lat, lng } },
                },
                {
                    name: 'Farther Shop',
                    vicinity: 'Perambur',
                    types: ['store', 'point_of_interest'],
                    geometry: { location: { lat: lat + 0.004, lng } },
                },
                {
                    name: 'Arun Bakery',
                    vicinity: 'Konnur High Rd, Otteri',
                    types: ['bakery', 'store', 'point_of_interest'],
                    geometry: { location: { lat: lat + 0.0005, lng } },
                },
            ],
            lat,
            lng
        );

        expect(pois).toHaveLength(2);
        expect(pois[0].name).toBe('Arun Bakery');
        expect(pois[1].name).toBe('Farther Shop');
    });

    test('prefers authoritative 600012 postal_code/plus_code over multi-pincode route 600011 and prepends Near landmark when exact street address missing', () => {
        const geocodeResults = [
            {
                types: ['plus_code'],
                formatted_address: '464X+6R Chennai, Tamil Nadu 600012, India',
                geometry: { location: { lat, lng } },
                address_components: [
                    { long_name: 'Otteri', types: ['sublocality_level_2', 'sublocality', 'political'] },
                    { long_name: 'Perambur', types: ['sublocality_level_1', 'sublocality', 'political'] },
                    { long_name: 'Chennai', types: ['locality', 'political'] },
                    { long_name: 'Tamil Nadu', types: ['administrative_area_level_1', 'political'] },
                    { long_name: '600012', types: ['postal_code'] },
                ],
            },
            {
                types: ['route'],
                formatted_address: 'Konnur High Rd, Perambur, Chennai, Tamil Nadu 600011, India',
                geometry: { location: { lat: lat + 0.005, lng: lng + 0.005 } },
                address_components: [
                    { long_name: 'Konnur High Rd', types: ['route'] },
                    { long_name: 'Perambur', types: ['sublocality_level_1', 'sublocality', 'political'] },
                    { long_name: 'Chennai', types: ['locality', 'political'] },
                    { long_name: 'Tamil Nadu', types: ['administrative_area_level_1', 'political'] },
                    { long_name: '600011', types: ['postal_code'] },
                ],
            },
        ];

        const nearbyPois = filterAndSortNearbyPois(
            [
                {
                    name: 'Arun Bakery',
                    vicinity: 'Konnur High Rd, Otteri, Chennai 600011',
                    types: ['bakery', 'food', 'point_of_interest', 'establishment'],
                    geometry: { location: { lat: lat + 0.0006, lng } },
                },
            ],
            lat,
            lng
        );

        const resolved = resolveGoogleGeocodeAddress({ geocodeResults, nearbyPois, lat, lng });
        expect(resolved).not.toBeNull();
        expect(resolved!.isExact).toBe(false);
        expect(resolved!.postalCode).toBe('600012');
        expect(resolved!.address).toContain('Near "Arun Bakery"');
        expect(resolved!.address).toContain('600012');
        expect(resolved!.address).not.toContain('600011');
    });

    test('keeps exact street_address without landmark prefix and enforces authoritative postal_code', () => {
        const geocodeResults = [
            {
                types: ['street_address'],
                formatted_address: '14, Anderson Rd, Jamalia, Chennai, Tamil Nadu 600012, India',
                geometry: { location: { lat: lat + 0.0001, lng } },
                address_components: [
                    { long_name: '14', types: ['street_number'] },
                    { long_name: 'Anderson Rd', types: ['route'] },
                    { long_name: 'Jamalia', types: ['sublocality_level_2', 'sublocality', 'political'] },
                    { long_name: 'Chennai', types: ['locality', 'political'] },
                    { long_name: '600012', types: ['postal_code'] },
                ],
            },
        ];

        const resolved = resolveGoogleGeocodeAddress({
            geocodeResults,
            nearbyPois: [],
            lat,
            lng,
        });
        expect(resolved?.isExact).toBe(true);
        expect(resolved?.address).toContain('14, Anderson Rd');
        expect(resolved?.address).toContain('600012');
    });

    test('OSM fallback uses Overpass landmark Near prefix when house_number missing', () => {
        const resolved = resolveOsmGeocodeAddress({
            nomData: {
                address: {
                    road: 'Strahans Road',
                    suburb: 'Otteri',
                    city: 'Chennai',
                    postcode: '600012',
                },
            },
            overpassLandmark: {
                name: 'Arun Bakery',
                vicinity: 'Strahans Road, Otteri',
                distanceKm: 0.08,
            },
        });
        expect(resolved?.isExact).toBe(false);
        expect(resolved?.address).toBe('Near "Arun Bakery", Strahans Road, Otteri, Chennai, 600012');
    });
});
