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
    const [mapLayout, setMapLayout] = useState({ width: 360, height });
    const [tooltipPoint, setTooltipPoint] = useState<{ x: number; y: number } | null>(null);
    const activePinRef = useRef<MapPinItem | null>(null);
    const pointReqIdRef = useRef(0);
    const regionThrottleRef = useRef(0);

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
    activePinRef.current = activeTooltipPin;

    const updateTooltipScreenPoint = React.useCallback((pin: MapPinItem | null) => {
        if (!pin || !mapRef.current || !mapReady) {
            setTooltipPoint(null);
            return;
        }
        const reqId = ++pointReqIdRef.current;
        mapRef.current
            .pointForCoordinate({ latitude: pin.latitude, longitude: pin.longitude })
            .then((pt) => {
                if (reqId !== pointReqIdRef.current) return;
                if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
                    setTooltipPoint({ x: pt.x, y: pt.y });
                }
            })
            .catch(() => {});
    }, [mapReady]);

    useEffect(() => {
        if (!activeTooltipPin || !mapReady) {
            setTooltipPoint(null);
            return;
        }
        updateTooltipScreenPoint(activeTooltipPin);
        const t1 = setTimeout(() => updateTooltipScreenPoint(activePinRef.current), 180);
        const t2 = setTimeout(() => updateTooltipScreenPoint(activePinRef.current), 380);
        return () => {
            clearTimeout(t1);
            clearTimeout(t2);
        };
    }, [activeTooltipPin?.id, mapReady, bottomInset, mapLayout.width, mapLayout.height, updateTooltipScreenPoint]);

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
        // Place the pin ~72% down in the visible slice above bottomInset so its anchored bubble fits cleanly above it
        const visH = Math.max(150, mapLayout.height - bottomInset);
        const desiredPinY = 56 + Math.min(visH - 36, Math.max(Math.min(138, visH - 20), visH * 0.72));
        const shiftPxY = desiredPinY - mapLayout.height * 0.5;
        const latPerPx = latDelta / Math.max(1, mapLayout.height);
        const next: Region = {
            latitude: pin.latitude + shiftPxY * latPerPx,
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
        <View
            style={[styles.container, { height, borderRadius, backgroundColor: colors.surfaceContainer }]}
            onLayout={(e) => {
                const { width: w, height: h } = e.nativeEvent.layout;
                if (w > 0 && h > 0 && (Math.abs(w - mapLayout.width) > 2 || Math.abs(h - mapLayout.height) > 2)) {
                    setMapLayout({ width: w, height: h });
                }
            }}
        >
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
                onRegionChange={() => {
                    const now = Date.now();
                    if (activePinRef.current && now - regionThrottleRef.current > 48) {
                        regionThrottleRef.current = now;
                        updateTooltipScreenPoint(activePinRef.current);
                    }
                }}
                onRegionChangeComplete={(nextRegion, details) => {
                    setRegion(nextRegion);
                    if (details?.isGesture && Date.now() >= programmaticMoveUntilRef.current) {
                        setUserInteracted(true);
                    }
                    if (activePinRef.current) {
                        updateTooltipScreenPoint(activePinRef.current);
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
                    const badgeLabel = rawName.length > 14 ? `${rawName.slice(0, 13)}…` : rawName;
                    return (
                        <React.Fragment key={`${pin.kind}-${pin.id}`}>
                            <PinBadgeMarker
                                coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
                                label={badgeLabel}
                                accent={bg}
                                isSelected={isSelected}
                                zIndex={isSelected ? 10 : 3}
                                onPress={() => handlePinPress(pin)}
                            />

                            {typeof pin.reporterLatitude === 'number' &&
                                typeof pin.reporterLongitude === 'number' &&
                                distApproxMeters(pin.latitude, pin.longitude, pin.reporterLatitude, pin.reporterLongitude) > 180 && (
                                    <PinBadgeMarker
                                        coordinate={{ latitude: pin.reporterLatitude, longitude: pin.reporterLongitude }}
                                        label="Reporter"
                                        accent={colors.secondary}
                                        isSelected={false}
                                        small
                                        zIndex={2}
                                        onPress={() => handlePinPress(pin)}
                                    />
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

            {/* Anchored Speech-Bubble Tooltip Positioned Directly Above Active Pin Badge */}
            {activeTooltipPin && tooltipPoint && (() => {
                const cardW = Math.min(204, Math.max(176, mapLayout.width - 28));
                const visBottomY = mapLayout.height - Math.max(18, bottomInset + 10);
                // Only show when pin is reasonably within the visible map viewport
                const pinVisible =
                    tooltipPoint.x > -24 &&
                    tooltipPoint.x < mapLayout.width + 24 &&
                    tooltipPoint.y > 42 &&
                    tooltipPoint.y < visBottomY + 24;
                if (!pinVisible) return null;

                const idealLeft = tooltipPoint.x - cardW / 2;
                const clampedLeft = Math.max(10, Math.min(mapLayout.width - cardW - 10, idealLeft));
                const tailOffset = Math.max(16, Math.min(cardW - 16, tooltipPoint.x - clampedLeft));
                const bubbleBottom = Math.max(
                    Math.max(20, bottomInset + 12),
                    Math.min(mapLayout.height - 156, mapLayout.height - tooltipPoint.y + 34)
                );

                return (
                    <View
                        style={[
                            styles.anchoredTooltipWrap,
                            {
                                left: clampedLeft,
                                bottom: bubbleBottom,
                                width: cardW,
                            },
                        ]}
                    >
                        <View style={[styles.tooltipCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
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
                                        numberOfLines={1}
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
                                    <X size={14} color={colors.textSecondary} />
                                </TouchableOpacity>
                            </View>

                            <Text style={[styles.tooltipTitle, { color: colors.text }]} numberOfLines={1}>
                                {activeTooltipPin.title}
                            </Text>
                            <Text style={[styles.tooltipDesc, { color: colors.textSecondary }]} numberOfLines={2}>
                                {activeTooltipPin.subtitle || activeTooltipPin.location}
                            </Text>

                            <TouchableOpacity
                                style={[styles.viewMoreBtn, { backgroundColor: colors.primary }]}
                                activeOpacity={0.85}
                                onPress={() => {
                                    onOpenPin?.(activeTooltipPin);
                                    onSelectPin?.(activeTooltipPin);
                                }}
                            >
                                <Text style={styles.viewMoreText}>View More</Text>
                                <ArrowRight size={12} color="#FFFFFF" />
                            </TouchableOpacity>
                        </View>
                        {/* Pointer Tail aligned directly to the active pin badge */}
                        <View style={[styles.anchoredTailOuter, { left: tailOffset - 7, borderTopColor: colors.border }]} />
                        <View style={[styles.anchoredTailInner, { left: tailOffset - 6, borderTopColor: colors.surface }]} />
                    </View>
                );
            })()}
        </View>
    );
}

/**
 * Custom Marker wrapper that snapshots cleanly on Android after layout settles
 * (tracksViewChanges flips true -> false) so item name pills are NEVER half-cut
 * and Google Maps does NOT leak native bitmaps every frame.
 */
const PinBadgeMarker = React.memo(function PinBadgeMarker({
    coordinate,
    label,
    accent,
    isSelected,
    small = false,
    zIndex = 3,
    onPress,
}: {
    coordinate: { latitude: number; longitude: number };
    label: string;
    accent: string;
    isSelected: boolean;
    small?: boolean;
    zIndex?: number;
    onPress: () => void;
}) {
    const [tracking, setTracking] = useState(true);

    useEffect(() => {
        setTracking(true);
        const timer = setTimeout(() => setTracking(false), 320);
        return () => clearTimeout(timer);
    }, [label, accent, isSelected, small]);

    return (
        <Marker
            coordinate={coordinate}
            anchor={{ x: 0.5, y: 1 }}
            onPress={onPress}
            zIndex={zIndex}
            tracksViewChanges={tracking}
        >
            <View collapsable={false} style={styles.dialoguePinWrap}>
                <View
                    collapsable={false}
                    style={[
                        styles.pinBubble,
                        small && styles.pinBubbleSmall,
                        isSelected
                            ? { backgroundColor: accent, borderColor: '#FFFFFF' }
                            : { backgroundColor: '#FFFFFF', borderColor: `${accent}88` },
                    ]}
                >
                    <View
                        style={[
                            styles.pinStatusDot,
                            small && styles.pinStatusDotSmall,
                            { backgroundColor: isSelected ? '#FFFFFF' : accent },
                        ]}
                    />
                    <Text
                        style={[
                            styles.pinText,
                            small && { fontSize: 8.5 },
                            { color: isSelected ? '#FFFFFF' : '#0F172A' },
                        ]}
                        numberOfLines={1}
                    >
                        {label}
                    </Text>
                </View>
                <View style={[styles.dialogueTail, { borderTopColor: isSelected ? accent : `${accent}88` }]} />
                <View style={[styles.anchorDot, { backgroundColor: accent }]} />
            </View>
        </Marker>
    );
});

const styles = StyleSheet.create({
    container: {
        width: '100%',
        overflow: 'hidden',
        position: 'relative',
    },
    dialoguePinWrap: {
        alignItems: 'center',
        paddingHorizontal: 3,
        paddingTop: 2,
    },
    pinBubble: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingLeft: 8,
        paddingRight: 10,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1.5,
        alignSelf: 'center',
    },
    pinBubbleSmall: {
        gap: 3,
        paddingLeft: 6,
        paddingRight: 8,
        paddingVertical: 2.5,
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
        fontSize: 10,
        fontWeight: '700',
        includeFontPadding: false,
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
    anchoredTooltipWrap: {
        position: 'absolute',
        zIndex: 20,
    },
    anchoredTailOuter: {
        position: 'absolute',
        bottom: -7,
        width: 0,
        height: 0,
        borderLeftWidth: 7,
        borderRightWidth: 7,
        borderTopWidth: 7,
        borderLeftColor: 'transparent',
        borderRightColor: 'transparent',
    },
    anchoredTailInner: {
        position: 'absolute',
        bottom: -5.5,
        width: 0,
        height: 0,
        borderLeftWidth: 6,
        borderRightWidth: 6,
        borderTopWidth: 6,
        borderLeftColor: 'transparent',
        borderRightColor: 'transparent',
    },
    tooltipCard: {
        borderRadius: 14,
        borderWidth: 1,
        padding: 9,
        gap: 3,
        overflow: 'hidden',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.16,
        shadowRadius: 14,
        elevation: 8,
    },
    tooltipTop: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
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
    tooltipTitle: {
        fontSize: 12,
        fontWeight: '700',
        marginTop: 1,
    },
    tooltipDesc: {
        fontSize: 10,
        lineHeight: 13.5,
    },
    viewMoreBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        borderRadius: 9999,
        paddingHorizontal: 10,
        paddingVertical: 5,
        marginTop: 4,
    },
    viewMoreText: {
        color: '#FFFFFF',
        fontSize: 10.5,
        fontWeight: '700',
    },
});
