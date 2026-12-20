import { ArrowRight, Crosshair, Minus, Plus, X } from 'lucide-react-native';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import MapView, { Circle, Marker, PROVIDER_GOOGLE, Region, UrlTile } from 'react-native-maps';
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
    circleRadiusMeters?: number;
    onRecenter?: () => void;
    onMapPress?: () => void;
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
    circleRadiusMeters = 1000,
    onRecenter,
    onMapPress,
    showSequentialTooltip = true,
}: LiveMapCanvasProps) {
    const { colors } = useTheme();
    const mapRef = useRef<MapView | null>(null);
    const hasAutoFramedRef = useRef(false);
    const [mapReady, setMapReady] = useState(false);

    const [cycleIndex, setCycleIndex] = useState(0);
    const [manualPinId, setManualPinId] = useState<string | null>(null);
    const [tooltipDismissed, setTooltipDismissed] = useState(false);
    const [cycleStarted, setCycleStarted] = useState(false);
    const [userInteracted, setUserInteracted] = useState(false);
    const programmaticMoveUntilRef = useRef(0);
    const userInteractedRef = useRef(false);
    userInteractedRef.current = userInteracted;

    const initialCenter = userCoords || (pins[0] ? { latitude: pins[0].latitude, longitude: pins[0].longitude } : { latitude: 13.0827, longitude: 80.2707 });

    const [region, setRegion] = useState<Region>({
        latitude: initialCenter.latitude,
        longitude: initialCenter.longitude,
        latitudeDelta: 0.02,
        longitudeDelta: 0.02,
    });

    // Prefer cycling pins within ~1 km of user when any exist; otherwise cycle all pins
    const cyclePins = useMemo(() => {
        if (!userCoords) return pins;
        const within1Km = pins.filter(
            (p) => distApproxMeters(userCoords.latitude, userCoords.longitude, p.latitude, p.longitude) <= 1200
        );
        return within1Km.length > 0 ? within1Km : pins;
    }, [pins, userCoords?.latitude, userCoords?.longitude]);

    useEffect(() => {
        if (selectedId) {
            setManualPinId(selectedId);
            setTooltipDismissed(false);
            setCycleStarted(true);
        }
    }, [selectedId]);

    useEffect(() => {
        if (!showSequentialTooltip || cyclePins.length === 0 || manualPinId || tooltipDismissed || userInteracted) return;
        const startDelay = cycleStarted ? 0 : 1200;
        let interval: ReturnType<typeof setInterval> | null = null;
        const starter = setTimeout(() => {
            setCycleStarted(true);
            interval = setInterval(() => {
                setCycleIndex((prev) => (prev + 1) % cyclePins.length);
            }, 4200);
        }, startDelay);
        return () => {
            clearTimeout(starter);
            if (interval) clearInterval(interval);
        };
    }, [showSequentialTooltip, cyclePins.length, manualPinId, tooltipDismissed, cycleStarted, userInteracted]);

    const activeTooltipPin = useMemo(() => {
        if (!pins.length || tooltipDismissed) return null;
        if (manualPinId) {
            return pins.find((p) => p.id === manualPinId) || pins[0];
        }
        if (!cycleStarted) return null;
        return cyclePins[cycleIndex % cyclePins.length] || null;
    }, [pins, cyclePins, manualPinId, cycleIndex, tooltipDismissed, cycleStarted]);

    const centerOn1Km = (coords: { latitude: number; longitude: number }, animated = true) => {
        if (!mapRef.current) return;
        const visHeight = Math.max(180, height - bottomInset);
        const latDelta = visHeight < 300 ? 0.024 : 0.02;
        const lngDelta = latDelta;
        // Shift map center slightly south so the user dot stays centered in the visible slice above the bottom sheet
        const bottomBias = bottomInset > 0 ? (bottomInset / Math.max(1, height)) * latDelta * 0.45 : 0;
        const next: Region = {
            latitude: coords.latitude - bottomBias,
            longitude: coords.longitude,
            latitudeDelta: latDelta,
            longitudeDelta: lngDelta,
        };
        setRegion(next);
        programmaticMoveUntilRef.current = Date.now() + 750;
        mapRef.current.animateToRegion(next, animated ? 350 : 0);
    };

    const panPinIntoView = (pin: MapPinItem, keepZoom = true) => {
        if (!mapRef.current) return;
        const latDelta = keepZoom ? Math.min(Math.max(region.latitudeDelta, 0.012), 0.022) : 0.02;
        const lngDelta = latDelta;
        // Offset south to leave room for the tooltip card floating directly above bottomInset
        const bottomBias = bottomInset > 0 ? (bottomInset / Math.max(1, height)) * latDelta * 0.5 : 0;
        const next: Region = {
            latitude: pin.latitude - bottomBias,
            longitude: pin.longitude,
            latitudeDelta: latDelta,
            longitudeDelta: lngDelta,
        };
        setRegion(next);
        programmaticMoveUntilRef.current = Date.now() + 750;
        mapRef.current.animateToRegion(next, 320);
    };

    // Default zoom to user's current location (~1 km radius) once ready
    useEffect(() => {
        if (!mapReady || !mapRef.current || hasAutoFramedRef.current || userInteractedRef.current) return;
        const runFrame = () => {
            if (!mapRef.current) return;
            if (userCoords) {
                centerOn1Km(userCoords, false);
                hasAutoFramedRef.current = true;
                return;
            }
            if (pins.length === 1) {
                panPinIntoView(pins[0], false);
                hasAutoFramedRef.current = true;
            } else if (pins.length > 1) {
                const padBottom = Math.max(92, bottomInset + 84);
                mapRef.current.fitToCoordinates(
                    pins.map((p) => ({ latitude: p.latitude, longitude: p.longitude })),
                    { edgePadding: { top: 64, right: 48, bottom: padBottom, left: 48 }, animated: false }
                );
                hasAutoFramedRef.current = true;
            }
        };
        const timer = setTimeout(runFrame, 120);
        return () => clearTimeout(timer);
    }, [mapReady, userCoords?.latitude, userCoords?.longitude, bottomInset, pins.length]);

    // Auto-pan smoothly whenever the active tooltip pin changes so pin & tooltip stay fully visible
    // (Skip auto-pan if user has interacted with the map unless they explicitly tapped a pin)
    useEffect(() => {
        if (!mapReady || !activeTooltipPin || !mapRef.current) return;
        if (userInteractedRef.current && !manualPinId) return;
        panPinIntoView(activeTooltipPin, true);
    }, [activeTooltipPin?.id, mapReady, bottomInset]);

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
        setCycleStarted(true);
        onSelectPin?.(pin);
        panPinIntoView(pin, true);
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
                onPanDrag={() => {
                    if (Date.now() < programmaticMoveUntilRef.current) return;
                    setUserInteracted(true);
                }}
                onRegionChangeComplete={(nextRegion, details) => {
                    setRegion(nextRegion);
                    if (details?.isGesture && Date.now() >= programmaticMoveUntilRef.current) {
                        setUserInteracted(true);
                    }
                }}
                onPress={(e) => {
                    if (e.nativeEvent?.action === 'marker-press') return;
                    onMapPress?.();
                }}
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
                {userCoords && (
                    <Circle
                        center={userCoords}
                        radius={circleRadiusMeters}
                        strokeColor="rgba(37, 99, 235, 0.45)"
                        fillColor="rgba(37, 99, 235, 0.06)"
                        strokeWidth={1.5}
                    />
                )}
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
                                    <View
                                        style={[
                                            styles.pinBubble,
                                            isSelected
                                                ? { backgroundColor: bg, borderColor: '#FFFFFF' }
                                                : { backgroundColor: 'rgba(255,255,255,0.97)', borderColor: `${bg}55` },
                                        ]}
                                    >
                                        <View style={[styles.pinStatusDot, { backgroundColor: isSelected ? '#FFFFFF' : bg }]} />
                                        <Text
                                            style={[styles.pinText, { color: isSelected ? '#FFFFFF' : '#0F172A' }]}
                                            numberOfLines={1}
                                        >
                                            {badgeLabel}
                                        </Text>
                                    </View>
                                    <View style={[styles.dialogueTail, { borderTopColor: isSelected ? bg : `${bg}66` }]} />
                                    <View style={[styles.anchorDot, { backgroundColor: bg }]} />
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
                                            <View style={[styles.pinBubble, styles.pinBubbleSmall, { backgroundColor: 'rgba(255,255,255,0.96)', borderColor: `${colors.secondary}66` }]}>
                                                <View style={[styles.pinStatusDot, styles.pinStatusDotSmall, { backgroundColor: colors.secondary }]} />
                                                <Text style={[styles.pinText, { fontSize: 8.5, color: '#0F172A' }]} numberOfLines={1}>Reporter</Text>
                                            </View>
                                            <View style={[styles.dialogueTail, { borderTopColor: `${colors.secondary}77` }]} />
                                            <View style={[styles.anchorDot, { backgroundColor: colors.secondary }]} />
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
                        setCycleStarted(false);
                        setUserInteracted(false);
                        if (userCoords) {
                            centerOn1Km(userCoords, true);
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
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.16,
        shadowRadius: 6,
        elevation: 5,
    },
    dialoguePinWrapActive: {
        transform: [{ scale: 1.08 }],
        shadowOpacity: 0.28,
        shadowRadius: 9,
        elevation: 8,
    },
    pinBubble: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingLeft: 6,
        paddingRight: 8,
        paddingVertical: 3.5,
        borderRadius: 999,
        borderWidth: 1.5,
        maxWidth: 112,
    },
    pinBubbleSmall: {
        gap: 3,
        paddingLeft: 5,
        paddingRight: 6.5,
        paddingVertical: 2,
    },
    pinStatusDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        flexShrink: 0,
    },
    pinStatusDotSmall: {
        width: 5,
        height: 5,
        borderRadius: 2.5,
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
    anchorDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        borderWidth: 1.5,
        borderColor: '#FFFFFF',
        marginTop: -1,
    },
    pinText: {
        color: '#0F172A',
        fontSize: 9.5,
        fontWeight: '700',
        letterSpacing: -0.1,
        flexShrink: 1,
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
        borderRadius: 14,
        borderWidth: 1,
        padding: 9,
        gap: 4,
        overflow: 'hidden',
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
        paddingVertical: 1.5,
        maxWidth: '82%',
    },
    tooltipBadgeText: {
        fontSize: 9,
        fontWeight: '700',
    },
    tooltipRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    tooltipTitle: {
        fontSize: 12,
        fontWeight: '700',
    },
    tooltipDesc: {
        fontSize: 10.5,
        lineHeight: 14,
        marginTop: 1,
    },
    viewMoreBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        borderRadius: 9999,
        paddingHorizontal: 9,
        paddingVertical: 5,
        flexShrink: 0,
    },
    viewMoreText: {
        color: '#FFFFFF',
        fontSize: 10.5,
        fontWeight: '700',
    },
});
