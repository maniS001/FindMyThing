import { ArrowRight, Crosshair, Minus, Plus, X } from 'lucide-react-native';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import MapView, { Marker, PROVIDER_GOOGLE, Region, UrlTile } from 'react-native-maps';
import { CARTO_VOYAGER_TILE_URL } from '../constants/api';
import { useTheme } from '../contexts/ThemeContext';

export interface MapPinItem {
    id: string;
    kind: 'LOST' | 'FOUND';
    title: string;
    subtitle: string;
    location: string;
    latitude: number;
    longitude: number;
    reporterLatitude?: number;
    reporterLongitude?: number;
    cashPrize?: string;
    distanceKm?: number;
    imageUri?: string;
    raw: any;
}

interface LiveMapCanvasProps {
    pins: MapPinItem[];
    selectedId?: string | null;
    onSelectPin?: (pin: MapPinItem) => void;
    onOpenPin?: (pin: MapPinItem) => void;
    userCoords?: { latitude: number; longitude: number } | null;
    height?: number;
    borderRadius?: number;
    bottomInset?: number;
    radiusLabel?: string;
    onRecenter?: () => void;
    showSequentialTooltip?: boolean;
}

function distApproxMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const dLat = (lat2 - lat1) * 111000;
    const dLon = (lon2 - lon1) * 111000 * Math.cos((lat1 * Math.PI) / 180);
    return Math.hypot(dLat, dLon);
}

export default function LiveMapCanvas({
    pins,
    selectedId,
    onSelectPin,
    onOpenPin,
    userCoords,
    height = 360,
    borderRadius = 24,
    bottomInset = 0,
    radiusLabel = 'Live Nearby Map',
    onRecenter,
    showSequentialTooltip = true,
}: LiveMapCanvasProps) {
    const { colors } = useTheme();
    const mapRef = useRef<MapView | null>(null);
    const hasAutoFramedRef = useRef(false);
    const [mapReady, setMapReady] = useState(false);

    const [cycleIndex, setCycleIndex] = useState(0);
    const [manualPinId, setManualPinId] = useState<string | null>(null);
    const [tooltipDismissed, setTooltipDismissed] = useState(false);

    const initialCenter = userCoords || (pins[0] ? { latitude: pins[0].latitude, longitude: pins[0].longitude } : { latitude: 13.0827, longitude: 80.2707 });

    const [region, setRegion] = useState<Region>({
        latitude: initialCenter.latitude,
        longitude: initialCenter.longitude,
        latitudeDelta: 0.05,
        longitudeDelta: 0.05,
    });

    useEffect(() => {
        if (selectedId) {
            setManualPinId(selectedId);
            setTooltipDismissed(false);
        }
    }, [selectedId]);

    useEffect(() => {
        if (!showSequentialTooltip || pins.length === 0 || manualPinId || tooltipDismissed) return;
        const interval = setInterval(() => {
            setCycleIndex((prev) => (prev + 1) % pins.length);
        }, 3800);
        return () => clearInterval(interval);
    }, [showSequentialTooltip, pins.length, manualPinId, tooltipDismissed]);

    const activeTooltipPin = useMemo(() => {
        if (!pins.length || tooltipDismissed) return null;
        if (manualPinId) {
            return pins.find((p) => p.id === manualPinId) || pins[0];
        }
        return pins[cycleIndex % pins.length] || null;
    }, [pins, manualPinId, cycleIndex, tooltipDismissed]);

    // Auto-frame map onto user location + nearby pins whenever map becomes ready or coords/pins load
    useEffect(() => {
        if (!mapReady || !mapRef.current) return;
        const padBottom = Math.max(92, bottomInset + 84);
        const runFrame = () => {
            if (!mapRef.current) return;
            if (userCoords) {
                const nearby = pins.filter((p) => distApproxMeters(userCoords.latitude, userCoords.longitude, p.latitude, p.longitude) <= 80000);
                const coords = [
                    { latitude: userCoords.latitude, longitude: userCoords.longitude },
                    ...nearby.map((p) => ({ latitude: p.latitude, longitude: p.longitude })),
                ];
                if (coords.length > 1) {
                    mapRef.current.fitToCoordinates(coords, {
                        edgePadding: { top: 64, right: 48, bottom: padBottom, left: 48 },
                        animated: hasAutoFramedRef.current,
                    });
                } else {
                    const next = { latitude: userCoords.latitude, longitude: userCoords.longitude, latitudeDelta: 0.045, longitudeDelta: 0.045 };
                    setRegion(next);
                    mapRef.current.animateToRegion(next, 350);
                }
                hasAutoFramedRef.current = true;
                return;
            }

            if (pins.length > 1) {
                mapRef.current.fitToCoordinates(
                    pins.map((p) => ({ latitude: p.latitude, longitude: p.longitude })),
                    { edgePadding: { top: 64, right: 48, bottom: padBottom, left: 48 }, animated: hasAutoFramedRef.current }
                );
                hasAutoFramedRef.current = true;
            } else if (pins.length === 1) {
                const next = { latitude: pins[0].latitude, longitude: pins[0].longitude, latitudeDelta: 0.05, longitudeDelta: 0.05 };
                setRegion(next);
                mapRef.current.animateToRegion(next, 350);
                hasAutoFramedRef.current = true;
            }
        };
        const timer = setTimeout(runFrame, 120);
        return () => clearTimeout(timer);
    }, [mapReady, userCoords?.latitude, userCoords?.longitude, bottomInset, pins]);

    const zoom = (factor: number) => {
        const next: Region = {
            ...region,
            latitudeDelta: Math.min(40, Math.max(0.004, region.latitudeDelta * factor)),
            longitudeDelta: Math.min(40, Math.max(0.004, region.longitudeDelta * factor)),
        };
        setRegion(next);
        mapRef.current?.animateToRegion(next, 200);
    };

    const handlePinPress = (pin: MapPinItem) => {
        setManualPinId(pin.id);
        setTooltipDismissed(false);
        onSelectPin?.(pin);
        mapRef.current?.animateToRegion(
            {
                latitude: pin.latitude,
                longitude: pin.longitude,
                latitudeDelta: Math.min(region.latitudeDelta, 0.04),
                longitudeDelta: Math.min(region.longitudeDelta, 0.04),
            },
            280
        );
    };

    return (
        <View style={[styles.container, { height, borderRadius, backgroundColor: colors.surfaceContainer }]}>
            <MapView
                ref={mapRef}
                provider={PROVIDER_GOOGLE}
                mapType={Platform.OS === 'android' ? 'none' : 'standard'}
                style={StyleSheet.absoluteFillObject}
                initialRegion={region}
                onMapReady={() => setMapReady(true)}
                onRegionChangeComplete={setRegion}
                showsUserLocation={Boolean(userCoords)}
                showsMyLocationButton={false}
            >
                <UrlTile
                    urlTemplate={CARTO_VOYAGER_TILE_URL}
                    maximumZ={19}
                    minimumZ={1}
                    tileSize={256}
                    flipY={false}
                    shouldReplaceMapContent={true}
                    zIndex={-1}
                />
                {pins.map((pin) => {
                    const isSelected = activeTooltipPin?.id === pin.id;
                    const bg = pin.kind === 'FOUND' ? colors.primary : pin.cashPrize ? colors.bounty : colors.error;
                    const rawName = (pin.title || (pin.kind === 'FOUND' ? 'Found' : 'Lost')).trim();
                    const badgeLabel = rawName.length > 16 ? `${rawName.slice(0, 15)}…` : rawName;
                    return (
                        <React.Fragment key={`${pin.kind}-${pin.id}`}>
                            <Marker
                                coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
                                anchor={{ x: 0.5, y: 1 }}
                                onPress={() => handlePinPress(pin)}
                                zIndex={isSelected ? 10 : 3}
                            >
                                <View style={[styles.dialoguePinWrap, isSelected && styles.dialoguePinWrapActive]}>
                                    <View style={[styles.pinBubble, { backgroundColor: bg, borderColor: '#FFFFFF' }]}>
                                        <Text style={styles.pinText} numberOfLines={1}>
                                            {badgeLabel}
                                        </Text>
                                    </View>
                                    <View style={[styles.dialogueTail, { borderTopColor: bg }]} />
                                </View>
                            </Marker>

                            {typeof pin.reporterLatitude === 'number' &&
                                typeof pin.reporterLongitude === 'number' &&
                                distApproxMeters(pin.latitude, pin.longitude, pin.reporterLatitude, pin.reporterLongitude) > 180 && (
                                    <Marker
                                        coordinate={{ latitude: pin.reporterLatitude, longitude: pin.reporterLongitude }}
                                        anchor={{ x: 0.5, y: 1 }}
                                        onPress={() => handlePinPress(pin)}
                                        zIndex={2}
                                    >
                                        <View style={styles.dialoguePinWrap}>
                                            <View style={[styles.pinBubble, styles.pinBubbleSmall, { backgroundColor: colors.secondary, borderColor: '#FFFFFF' }]}>
                                                <Text style={[styles.pinText, { fontSize: 8.5 }]} numberOfLines={1}>Reporter</Text>
                                            </View>
                                            <View style={[styles.dialogueTail, { borderTopColor: colors.secondary }]} />
                                        </View>
                                    </Marker>
                                )}
                        </React.Fragment>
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
                        <Plus size={17} color={colors.text} />
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.zoomBtn} onPress={() => zoom(1.7)}>
                        <Minus size={17} color={colors.text} />
                    </TouchableOpacity>
                </View>

                <TouchableOpacity
                    style={[styles.recenterBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    onPress={() => {
                        setManualPinId(null);
                        setTooltipDismissed(false);
                        if (userCoords) {
                            const next = { latitude: userCoords.latitude, longitude: userCoords.longitude, latitudeDelta: 0.04, longitudeDelta: 0.04 };
                            setRegion(next);
                            mapRef.current?.animateToRegion(next, 350);
                        }
                        onRecenter?.();
                    }}
                >
                    <Crosshair size={17} color={colors.primary} />
                </TouchableOpacity>
            </View>

            {/* Sequential One-by-One / Clicked Tooltip Dialogue Card */}
            {activeTooltipPin && (
                <View style={[styles.tooltipCard, { bottom: Math.max(20, bottomInset + 14), backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={styles.tooltipTop}>
                        <View
                            style={[
                                styles.tooltipBadge,
                                {
                                    backgroundColor: activeTooltipPin.cashPrize
                                        ? colors.bountyContainer
                                        : activeTooltipPin.kind === 'FOUND'
                                            ? colors.surfaceVariant
                                            : colors.errorContainer,
                                },
                            ]}
                        >
                            <Text
                                style={[
                                    styles.tooltipBadgeText,
                                    {
                                        color: activeTooltipPin.cashPrize
                                            ? colors.bountyText
                                            : activeTooltipPin.kind === 'FOUND'
                                                ? colors.primary
                                                : colors.errorText,
                                    },
                                ]}
                            >
                                {activeTooltipPin.cashPrize
                                    ? `${activeTooltipPin.cashPrize} Reward`
                                    : activeTooltipPin.kind === 'FOUND'
                                        ? 'Reported Found'
                                        : 'Lost Complaint'}
                            </Text>
                        </View>
                        <TouchableOpacity
                            onPress={() => {
                                setManualPinId(null);
                                setTooltipDismissed(true);
                            }}
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        >
                            <X size={15} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>

                    <View style={styles.tooltipRow}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={[styles.tooltipTitle, { color: colors.text }]} numberOfLines={1}>
                                {activeTooltipPin.title}
                            </Text>
                            <Text style={[styles.tooltipDesc, { color: colors.textSecondary }]} numberOfLines={2}>
                                {activeTooltipPin.subtitle || activeTooltipPin.location}
                            </Text>
                        </View>
                        <TouchableOpacity
                            style={[styles.viewMoreBtn, { backgroundColor: colors.primary }]}
                            activeOpacity={0.85}
                            onPress={() => {
                                onOpenPin?.(activeTooltipPin);
                                onSelectPin?.(activeTooltipPin);
                            }}
                        >
                            <Text style={styles.viewMoreText}>View More</Text>
                            <ArrowRight size={13} color="#FFFFFF" />
                        </TouchableOpacity>
                    </View>
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        width: '100%',
        overflow: 'hidden',
        position: 'relative',
    },
    dialoguePinWrap: {
        alignItems: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 4,
        elevation: 4,
    },
    dialoguePinWrapActive: {
        transform: [{ scale: 1.1 }],
    },
    pinBubble: {
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 8,
        borderWidth: 1.5,
        maxWidth: 96,
    },
    pinBubbleSmall: {
        paddingHorizontal: 5,
        paddingVertical: 1.5,
        borderRadius: 7,
    },
    dialogueTail: {
        width: 0,
        height: 0,
        marginTop: -1,
        borderLeftWidth: 4,
        borderRightWidth: 4,
        borderTopWidth: 5,
        borderLeftColor: 'transparent',
        borderRightColor: 'transparent',
    },
    pinText: {
        color: '#FFFFFF',
        fontSize: 9.5,
        fontWeight: '700',
    },
    topRow: {
        position: 'absolute',
        top: 12,
        left: 12,
        right: 12,
        flexDirection: 'row',
        alignItems: 'center',
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        borderRadius: 9999,
        paddingHorizontal: 12,
        paddingVertical: 6,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
        elevation: 3,
    },
    statusDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    statusText: {
        fontSize: 11,
        fontWeight: '600',
    },
    controlsCol: {
        position: 'absolute',
        right: 12,
        top: 12,
        gap: 8,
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
        width: 36,
        height: 34,
        alignItems: 'center',
        justifyContent: 'center',
        borderBottomWidth: 1,
        borderBottomColor: 'transparent',
    },
    recenterBtn: {
        width: 36,
        height: 36,
        borderRadius: 18,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
        elevation: 3,
    },
    tooltipCard: {
        position: 'absolute',
        bottom: 24,
        left: 12,
        right: 12,
        borderRadius: 16,
        borderWidth: 1,
        padding: 10,
        gap: 5,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.14,
        shadowRadius: 14,
        elevation: 6,
    },
    tooltipTop: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    tooltipBadge: {
        borderRadius: 9999,
        paddingHorizontal: 7,
        paddingVertical: 2,
    },
    tooltipBadgeText: {
        fontSize: 9.5,
        fontWeight: '700',
    },
    tooltipRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    tooltipTitle: {
        fontSize: 12.5,
        fontWeight: '700',
    },
    tooltipDesc: {
        fontSize: 11,
        lineHeight: 15,
        marginTop: 2,
    },
    viewMoreBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        borderRadius: 9999,
        paddingHorizontal: 10,
        paddingVertical: 6,
    },
    viewMoreText: {
        color: '#FFFFFF',
        fontSize: 11,
        fontWeight: '700',
    },
});
