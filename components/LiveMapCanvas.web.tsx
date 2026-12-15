import { Crosshair, MapPin, Minus, Plus } from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useTheme } from '../contexts/ThemeContext';
import { GOOGLE_MAPS_CLIENT_KEY } from '../utils/placesService';

export interface MapPinItem {
    id: string;
    kind: 'LOST' | 'FOUND';
    title: string;
    subtitle: string;
    location: string;
    latitude: number;
    longitude: number;
    cashPrize?: string;
    distanceKm?: number;
    imageUri?: string;
    raw: any;
}

interface LiveMapCanvasProps {
    pins: MapPinItem[];
    selectedId?: string | null;
    onSelectPin?: (pin: MapPinItem) => void;
    userCoords?: { latitude: number; longitude: number } | null;
    height?: number;
    radiusLabel?: string;
    onRecenter?: () => void;
}

function loadGoogleMapsApi(): Promise<boolean> {
    if (typeof window === 'undefined') return Promise.resolve(false);
    if ((window as any).google?.maps?.Map) return Promise.resolve(true);

    return new Promise((resolve) => {
        const existing = document.getElementById('findmything-gmaps-js') as HTMLScriptElement | null;
        if (existing) {
            const check = setInterval(() => {
                if ((window as any).google?.maps?.Map) {
                    clearInterval(check);
                    resolve(true);
                }
            }, 150);
            setTimeout(() => {
                clearInterval(check);
                resolve(Boolean((window as any).google?.maps?.Map));
            }, 6000);
            return;
        }
        const script = document.createElement('script');
        script.id = 'findmything-gmaps-js';
        script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GOOGLE_MAPS_CLIENT_KEY)}`;
        script.async = true;
        script.onload = () => resolve(Boolean((window as any).google?.maps?.Map));
        script.onerror = () => resolve(false);
        document.head.appendChild(script);
    });
}

export default function LiveMapCanvas({
    pins,
    selectedId,
    onSelectPin,
    userCoords,
    height = 540,
    radiusLabel = 'Live Nearby Map',
    onRecenter,
}: LiveMapCanvasProps) {
    const { colors } = useTheme();
    const mapHostRef = useRef<HTMLDivElement | null>(null);
    const mapInstanceRef = useRef<any>(null);
    const markersRef = useRef<any[]>([]);
    const [mapsReady, setMapsReady] = useState(false);

    const centerLat = userCoords?.latitude ?? pins[0]?.latitude ?? 19.076;
    const centerLng = userCoords?.longitude ?? pins[0]?.longitude ?? 72.8777;

    useEffect(() => {
        let mounted = true;
        loadGoogleMapsApi().then((ok) => {
            if (!mounted || !ok || !mapHostRef.current) return;
            const gmaps = (window as any).google.maps;
            if (!mapInstanceRef.current) {
                mapInstanceRef.current = new gmaps.Map(mapHostRef.current, {
                    center: { lat: centerLat, lng: centerLng },
                    zoom: 13,
                    disableDefaultUI: true,
                    gestureHandling: 'greedy',
                    styles: [
                        { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
                    ],
                });
            }
            setMapsReady(true);
        });
        return () => {
            mounted = false;
        };
    }, []);

    useEffect(() => {
        const map = mapInstanceRef.current;
        if (!map || !userCoords) return;
        map.panTo({ lat: userCoords.latitude, lng: userCoords.longitude });
    }, [userCoords?.latitude, userCoords?.longitude]);

    useEffect(() => {
        const map = mapInstanceRef.current;
        const gmaps = (window as any).google?.maps;
        if (!map || !gmaps || !mapsReady) return;

        markersRef.current.forEach((m) => m.setMap(null));
        markersRef.current = [];

        pins.forEach((pin) => {
            const isSelected = pin.id === selectedId;
            const fill = pin.kind === 'FOUND' ? '#2563EB' : pin.cashPrize ? '#B45309' : '#DC2626';
            const labelText = pin.cashPrize
                ? pin.cashPrize
                : pin.kind === 'FOUND'
                    ? 'Found'
                    : 'Lost';
            const marker = new gmaps.Marker({
                position: { lat: pin.latitude, lng: pin.longitude },
                map,
                title: pin.title,
                label: {
                    text: labelText,
                    color: '#FFFFFF',
                    fontSize: '11px',
                    fontWeight: '700',
                },
                icon: {
                    path: 'M -28,-13 L 28,-13 A 13,13 0 0 1 28,13 L -28,13 A 13,13 0 0 1 -28,-13 Z',
                    fillColor: fill,
                    fillOpacity: 1,
                    strokeColor: '#FFFFFF',
                    strokeWeight: isSelected ? 3 : 2,
                    scale: isSelected ? 1.12 : 1,
                },
            });
            marker.addListener('click', () => onSelectPin?.(pin));
            markersRef.current.push(marker);
        });

        if (userCoords) {
            const userDot = new gmaps.Marker({
                position: { lat: userCoords.latitude, lng: userCoords.longitude },
                map,
                title: 'Your Location',
                icon: {
                    path: gmaps.SymbolPath.CIRCLE,
                    scale: 8,
                    fillColor: '#2563EB',
                    fillOpacity: 1,
                    strokeColor: '#FFFFFF',
                    strokeWeight: 3,
                },
            });
            markersRef.current.push(userDot);
        }
    }, [pins, selectedId, mapsReady, userCoords]);

    const handleZoom = (delta: number) => {
        const map = mapInstanceRef.current;
        if (!map) return;
        map.setZoom((map.getZoom() || 13) + delta);
    };

    return (
        <View style={[styles.container, { height, backgroundColor: '#F2EFE9', borderColor: colors.border }]}>
            <div ref={mapHostRef} style={{ width: '100%', height: '100%' }} />

            {/* Stylized Fallback Interactive Overlay when Google Map JS is unavailable */}
            {!mapsReady && (
                <View style={styles.fallbackLayer}>
                    <View style={styles.fallbackPinsRow}>
                        {pins.slice(0, 6).map((pin) => {
                            const isSelected = pin.id === selectedId;
                            const bg = pin.kind === 'FOUND' ? colors.primary : pin.cashPrize ? colors.bounty : colors.error;
                            return (
                                <TouchableOpacity
                                    key={pin.id}
                                    onPress={() => onSelectPin?.(pin)}
                                    style={[
                                        styles.fallbackPin,
                                        { backgroundColor: bg, borderWidth: isSelected ? 3 : 1.5, borderColor: '#FFFFFF' },
                                    ]}
                                >
                                    <MapPin size={12} color="#FFFFFF" />
                                    <Text style={styles.fallbackPinText} numberOfLines={1}>
                                        {pin.cashPrize ? pin.cashPrize : pin.title.slice(0, 14)}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                </View>
            )}

            {/* Floating Live Map Header Pill */}
            <View style={styles.topRow} pointerEvents="box-none">
                <View style={[styles.statusPill, { backgroundColor: colors.surface }]}>
                    <View style={[styles.statusDot, { backgroundColor: colors.secondary }]} />
                    <Text style={[styles.statusText, { color: colors.text }]} numberOfLines={1}>
                        {radiusLabel}
                    </Text>
                </View>
            </View>

            {/* Right Map Controls */}
            <View style={styles.controlsCol}>
                <View style={[styles.zoomBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <TouchableOpacity style={[styles.zoomBtn, { borderBottomColor: colors.border }]} onPress={() => handleZoom(1)}>
                        <Plus size={18} color={colors.text} />
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.zoomBtn} onPress={() => handleZoom(-1)}>
                        <Minus size={18} color={colors.text} />
                    </TouchableOpacity>
                </View>

                <TouchableOpacity
                    style={[styles.recenterBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    onPress={() => {
                        if (mapInstanceRef.current && userCoords) {
                            mapInstanceRef.current.panTo({ lat: userCoords.latitude, lng: userCoords.longitude });
                            mapInstanceRef.current.setZoom(14);
                        }
                        onRecenter?.();
                    }}
                >
                    <Crosshair size={18} color={colors.primary} />
                </TouchableOpacity>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        width: '100%',
        borderRadius: 24,
        overflow: 'hidden',
        position: 'relative',
        borderWidth: 1,
    },
    fallbackLayer: {
        ...StyleSheet.absoluteFillObject,
        backgroundColor: '#EBF2EE',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 20,
    },
    fallbackPinsRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        gap: 10,
    },
    fallbackPin: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 9999,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.16,
        shadowRadius: 8,
    },
    fallbackPinText: {
        color: '#FFFFFF',
        fontSize: 12,
        fontWeight: '700',
    },
    topRow: {
        position: 'absolute',
        top: 14,
        left: 14,
        right: 14,
        flexDirection: 'row',
        alignItems: 'center',
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        borderRadius: 9999,
        paddingHorizontal: 13,
        paddingVertical: 7,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
    },
    statusDot: {
        width: 9,
        height: 9,
        borderRadius: 5,
    },
    statusText: {
        fontSize: 12,
        fontWeight: '600',
    },
    controlsCol: {
        position: 'absolute',
        right: 14,
        top: 14,
        gap: 10,
        alignItems: 'center',
    },
    zoomBox: {
        borderRadius: 14,
        borderWidth: 1,
        overflow: 'hidden',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
    },
    zoomBtn: {
        width: 38,
        height: 36,
        alignItems: 'center',
        justifyContent: 'center',
        borderBottomWidth: 1,
        borderBottomColor: 'transparent',
    },
    recenterBtn: {
        width: 38,
        height: 38,
        borderRadius: 19,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
    },
});
