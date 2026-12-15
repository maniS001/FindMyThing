import { Crosshair, Minus, Plus } from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import MapView, { Marker, PROVIDER_GOOGLE, Region } from 'react-native-maps';
import { useTheme } from '../contexts/ThemeContext';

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

export default function LiveMapCanvas({
    pins,
    selectedId,
    onSelectPin,
    userCoords,
    height = 460,
    radiusLabel = 'Live Nearby Map',
    onRecenter,
}: LiveMapCanvasProps) {
    const { colors } = useTheme();
    const mapRef = useRef<MapView | null>(null);

    const initialCenter = userCoords || (pins[0] ? { latitude: pins[0].latitude, longitude: pins[0].longitude } : { latitude: 19.076, longitude: 72.8777 });

    const [region, setRegion] = useState<Region>({
        latitude: initialCenter.latitude,
        longitude: initialCenter.longitude,
        latitudeDelta: 0.05,
        longitudeDelta: 0.05,
    });

    useEffect(() => {
        if (userCoords) {
            const next = {
                latitude: userCoords.latitude,
                longitude: userCoords.longitude,
                latitudeDelta: 0.05,
                longitudeDelta: 0.05,
            };
            setRegion(next);
            mapRef.current?.animateToRegion(next, 350);
        }
    }, [userCoords?.latitude, userCoords?.longitude]);

    const zoom = (factor: number) => {
        const next: Region = {
            ...region,
            latitudeDelta: Math.min(40, Math.max(0.004, region.latitudeDelta * factor)),
            longitudeDelta: Math.min(40, Math.max(0.004, region.longitudeDelta * factor)),
        };
        setRegion(next);
        mapRef.current?.animateToRegion(next, 200);
    };

    return (
        <View style={[styles.container, { height, backgroundColor: colors.surfaceContainer }]}>
            <MapView
                ref={mapRef}
                provider={PROVIDER_GOOGLE}
                style={StyleSheet.absoluteFillObject}
                initialRegion={region}
                onRegionChangeComplete={setRegion}
                showsUserLocation={Boolean(userCoords)}
                showsMyLocationButton={false}
            >
                {pins.map((pin) => {
                    const isSelected = selectedId === pin.id;
                    const bg = pin.kind === 'FOUND'
                        ? colors.primary
                        : pin.cashPrize
                            ? colors.bounty
                            : colors.error;
                    return (
                        <Marker
                            key={`${pin.kind}-${pin.id}`}
                            coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
                            onPress={() => onSelectPin?.(pin)}
                        >
                            <View
                                style={[
                                    styles.pinPill,
                                    {
                                        backgroundColor: bg,
                                        borderColor: isSelected ? '#FFFFFF' : 'rgba(255,255,255,0.85)',
                                        transform: [{ scale: isSelected ? 1.12 : 1 }],
                                    },
                                ]}
                            >
                                <Text style={styles.pinText} numberOfLines={1}>
                                    {pin.cashPrize
                                        ? `${pin.cashPrize}`
                                        : pin.kind === 'FOUND'
                                            ? 'Found'
                                            : pin.title.slice(0, 12)}
                                </Text>
                            </View>
                        </Marker>
                    );
                })}
            </MapView>

            {/* Floating Live Map Header Pill */}
            <View style={styles.topRow} pointerEvents="box-none">
                <View style={[styles.statusPill, { backgroundColor: colors.surface }]}>
                    <View style={[styles.statusDot, { backgroundColor: colors.secondary }]} />
                    <Text style={[styles.statusText, { color: colors.text }]} numberOfLines={1}>
                        {radiusLabel}
                    </Text>
                </View>
            </View>

            {/* Map Right Controls */}
            <View style={styles.controlsCol}>
                <View style={[styles.zoomBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <TouchableOpacity style={[styles.zoomBtn, { borderBottomColor: colors.border }]} onPress={() => zoom(0.55)}>
                        <Plus size={18} color={colors.text} />
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.zoomBtn} onPress={() => zoom(1.7)}>
                        <Minus size={18} color={colors.text} />
                    </TouchableOpacity>
                </View>

                <TouchableOpacity
                    style={[styles.recenterBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    onPress={() => {
                        if (userCoords) {
                            const next = {
                                latitude: userCoords.latitude,
                                longitude: userCoords.longitude,
                                latitudeDelta: 0.04,
                                longitudeDelta: 0.04,
                            };
                            setRegion(next);
                            mapRef.current?.animateToRegion(next, 350);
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
    },
    pinPill: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 9999,
        borderWidth: 2,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.22,
        shadowRadius: 6,
        elevation: 4,
        maxWidth: 110,
    },
    pinText: {
        color: '#FFFFFF',
        fontSize: 11.5,
        fontWeight: '700',
    },
    topRow: {
        position: 'absolute',
        top: 14,
        left: 14,
        right: 14,
        flexDirection: 'row',
        justifyContent: 'space-between',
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
        elevation: 3,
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
        elevation: 3,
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
        elevation: 3,
    },
});
