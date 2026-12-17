import { ArrowRight, Crosshair, Minus, Plus, X } from 'lucide-react-native';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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
    radiusLabel?: string;
    onRecenter?: () => void;
    showSequentialTooltip?: boolean;
}

function loadLeaflet(): Promise<boolean> {
    if (typeof window === 'undefined') return Promise.resolve(false);
    if ((window as any).L && (window as any).L.map) return Promise.resolve(true);

    return new Promise((resolve) => {
        if (!document.getElementById('findmything-leaflet-css')) {
            const link = document.createElement('link');
            link.id = 'findmything-leaflet-css';
            link.rel = 'stylesheet';
            link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
            document.head.appendChild(link);
        }

        if (!document.getElementById('findmything-leaflet-style')) {
            const style = document.createElement('style');
            style.id = 'findmything-leaflet-style';
            style.textContent = `
                .fmt-pin-pill {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    padding: 4px 10px;
                    border-radius: 9999px;
                    color: #ffffff;
                    font-family: "Public Sans", -apple-system, BlinkMacSystemFont, sans-serif;
                    font-size: 11px;
                    font-weight: 700;
                    border: 2px solid #ffffff;
                    box-shadow: 0 4px 12px rgba(15, 23, 42, 0.24);
                    white-space: nowrap;
                    cursor: pointer;
                    transition: transform 150ms ease;
                }
                .fmt-pin-pill.active {
                    transform: scale(1.14);
                    box-shadow: 0 6px 18px rgba(37, 99, 235, 0.36);
                }
                .fmt-user-dot {
                    width: 16px;
                    height: 16px;
                    border-radius: 9999px;
                    background: #2563EB;
                    border: 3px solid #ffffff;
                    box-shadow: 0 0 0 6px rgba(37, 99, 235, 0.22);
                }
                .leaflet-popup-content-wrapper {
                    border-radius: 16px !important;
                    padding: 0 !important;
                    box-shadow: 0 10px 28px rgba(15, 23, 42, 0.18) !important;
                }
                .leaflet-popup-content {
                    margin: 10px 12px !important;
                    min-width: 185px;
                    max-width: 230px;
                }
            `;
            document.head.appendChild(style);
        }

        const existing = document.getElementById('findmything-leaflet-js') as HTMLScriptElement | null;
        if (existing) {
            const timer = setInterval(() => {
                if ((window as any).L?.map) {
                    clearInterval(timer);
                    resolve(true);
                }
            }, 120);
            setTimeout(() => {
                clearInterval(timer);
                resolve(Boolean((window as any).L?.map));
            }, 7000);
            return;
        }

        const script = document.createElement('script');
        script.id = 'findmything-leaflet-js';
        script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
        script.async = true;
        script.onload = () => resolve(Boolean((window as any).L?.map));
        script.onerror = () => resolve(false);
        document.head.appendChild(script);
    });
}

function escapeHtml(raw: string): string {
    return String(raw || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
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
    radiusLabel = 'Live Nearby Map',
    onRecenter,
    showSequentialTooltip = true,
}: LiveMapCanvasProps) {
    const { colors } = useTheme();
    const mapHostRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<any>(null);
    const layerGroupRef = useRef<any>(null);
    const markerMapRef = useRef<Map<string, any>>(new Map());
    const [leafletReady, setLeafletReady] = useState(false);

    // One-by-one active tooltip state
    const [cycleIndex, setCycleIndex] = useState(0);
    const [manualPinId, setManualPinId] = useState<string | null>(null);
    const [tooltipDismissed, setTooltipDismissed] = useState(false);

    const onSelectRef = useRef(onSelectPin);
    const onOpenRef = useRef(onOpenPin);
    onSelectRef.current = onSelectPin;
    onOpenRef.current = onOpenPin;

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

    useEffect(() => {
        let mounted = true;
        loadLeaflet().then((ok) => {
            if (!mounted || !ok || !mapHostRef.current) return;
            const L = (window as any).L;
            if (!mapRef.current) {
                const startLat = userCoords?.latitude ?? pins[0]?.latitude ?? 13.0827;
                const startLng = userCoords?.longitude ?? pins[0]?.longitude ?? 80.2707;
                const map = L.map(mapHostRef.current, {
                    zoomControl: false,
                    attributionControl: false,
                }).setView([startLat, startLng], 13);

                const voyager = L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
                    maxZoom: 19,
                });
                voyager.on('tileerror', () => {
                    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);
                });
                voyager.addTo(map);

                layerGroupRef.current = L.layerGroup().addTo(map);
                mapRef.current = map;
                setTimeout(() => map.invalidateSize(), 150);
            }
            setLeafletReady(true);
        });
        return () => {
            mounted = false;
        };
    }, []);

    useEffect(() => {
        if (!leafletReady || !mapRef.current || !layerGroupRef.current) return;
        const L = (window as any).L;
        const layer = layerGroupRef.current;
        const map = mapRef.current;
        layer.clearLayers();
        markerMapRef.current.clear();

        const boundsPoints: [number, number][] = [];

        if (userCoords) {
            boundsPoints.push([userCoords.latitude, userCoords.longitude]);
            const userIcon = L.divIcon({
                className: '',
                html: `<div class="fmt-user-dot" title="Your Location"></div>`,
                iconSize: [16, 16],
                iconAnchor: [8, 8],
            });
            L.marker([userCoords.latitude, userCoords.longitude], { icon: userIcon, zIndexOffset: 900 }).addTo(layer);
        }

        pins.forEach((pin) => {
            const isSelected = activeTooltipPin?.id === pin.id;
            const bg = pin.kind === 'FOUND' ? '#2563EB' : pin.cashPrize ? '#B45309' : '#DC2626';
            const badgeLabel = pin.cashPrize
                ? pin.cashPrize
                : pin.kind === 'FOUND'
                    ? 'Found'
                    : 'Lost';

            const icon = L.divIcon({
                className: '',
                html: `<div class="fmt-pin-pill ${isSelected ? 'active' : ''}" style="background:${bg}">${escapeHtml(badgeLabel)}</div>`,
                iconAnchor: [28, 13],
            });

            const marker = L.marker([pin.latitude, pin.longitude], {
                icon,
                zIndexOffset: isSelected ? 800 : 300,
            }).addTo(layer);

            marker.on('click', () => {
                setManualPinId(pin.id);
                setTooltipDismissed(false);
                onSelectRef.current?.(pin);
            });

            markerMapRef.current.set(pin.id, marker);
            boundsPoints.push([pin.latitude, pin.longitude]);

            // Optional distinct reporter location marker when significantly different from item pin
            if (
                typeof pin.reporterLatitude === 'number' &&
                typeof pin.reporterLongitude === 'number' &&
                distApproxMeters(pin.latitude, pin.longitude, pin.reporterLatitude, pin.reporterLongitude) > 180
            ) {
                const repIcon = L.divIcon({
                    className: '',
                    html: `<div class="fmt-pin-pill" style="background:#047857;font-size:10px;padding:3px 8px;">Reporter</div>`,
                    iconAnchor: [26, 11],
                });
                const repMarker = L.marker([pin.reporterLatitude, pin.reporterLongitude], { icon: repIcon }).addTo(layer);
                repMarker.on('click', () => {
                    setManualPinId(pin.id);
                    setTooltipDismissed(false);
                    onSelectRef.current?.(pin);
                });
            }
        });

        // Auto-frame nearby items + user coords when pins first load or coordinates change
        if (!manualPinId) {
            if (userCoords) {
                const nearby = pins.filter((p) => distApproxMeters(userCoords.latitude, userCoords.longitude, p.latitude, p.longitude) <= 80000);
                const focusPts: [number, number][] = [[userCoords.latitude, userCoords.longitude], ...nearby.map((p) => [p.latitude, p.longitude] as [number, number])];
                if (focusPts.length > 1) {
                    map.fitBounds(L.latLngBounds(focusPts), { padding: [36, 36], maxZoom: 14 });
                } else {
                    map.setView([userCoords.latitude, userCoords.longitude], 13);
                }
            } else if (boundsPoints.length > 1) {
                map.fitBounds(L.latLngBounds(boundsPoints), { padding: [36, 36], maxZoom: 14 });
            } else if (boundsPoints.length === 1) {
                map.setView(boundsPoints[0], 13);
            }
        }
    }, [pins, userCoords?.latitude, userCoords?.longitude, leafletReady]);

    // Sync active marker popup one-by-one (close old, open current)
    useEffect(() => {
        if (!leafletReady || !mapRef.current) return;
        const map = mapRef.current;
        map.closePopup();
        if (!activeTooltipPin) return;

        const marker = markerMapRef.current.get(activeTooltipPin.id);
        if (!marker) return;

        const isFound = activeTooltipPin.kind === 'FOUND';
        const tagText = activeTooltipPin.cashPrize
            ? `${escapeHtml(activeTooltipPin.cashPrize)} Reward`
            : isFound
                ? 'Reported Found'
                : 'Lost Complaint';
        const tagBg = activeTooltipPin.cashPrize ? '#FEF3C7' : isFound ? '#EFF6FF' : '#FEE2E2';
        const tagColor = activeTooltipPin.cashPrize ? '#78350F' : isFound ? '#1D4ED8' : '#991B1B';
        const desc = escapeHtml((activeTooltipPin.subtitle || activeTooltipPin.location || '').slice(0, 88));

        const container = document.createElement('div');
        container.style.fontFamily = '"Public Sans", -apple-system, sans-serif';
        container.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
                <span style="background:${tagBg};color:${tagColor};padding:2px 8px;border-radius:9999px;font-size:10.5px;font-weight:700;">${tagText}</span>
                <button type="button" data-action="close" style="border:none;background:transparent;color:#64748B;font-size:14px;cursor:pointer;padding:0 2px;">×</button>
            </div>
            <div style="font-size:13px;font-weight:700;color:#0F172A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(activeTooltipPin.title)}</div>
            <div style="font-size:11.5px;color:#475569;margin-top:2px;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${desc}</div>
            <button type="button" data-action="more" style="margin-top:7px;width:100%;border:none;border-radius:9999px;background:#2563EB;color:#FFFFFF;font-size:11.5px;font-weight:700;padding:6px 10px;cursor:pointer;">View More →</button>
        `;

        const closeBtn = container.querySelector('[data-action="close"]');
        const moreBtn = container.querySelector('[data-action="more"]');
        closeBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            setManualPinId(null);
            setTooltipDismissed(true);
            map.closePopup();
        });
        moreBtn?.addEventListener('click', (e) => {
            e.stopPropagation();
            onOpenRef.current?.(activeTooltipPin);
            onSelectRef.current?.(activeTooltipPin);
        });

        marker.bindPopup(container, {
            closeButton: false,
            autoPan: false,
            offset: [0, -10],
        }).openPopup();
    }, [activeTooltipPin?.id, leafletReady]);

    return (
        <View style={[styles.container, { height, borderRadius, backgroundColor: colors.surfaceContainer, borderColor: colors.border }]}>
            <div ref={mapHostRef} style={{ width: '100%', height: '100%', zIndex: 1 }} />

            {/* Floating Status Pill */}
            <View style={styles.topRow} pointerEvents="box-none">
                <View style={[styles.statusPill, { backgroundColor: colors.surface }]}>
                    <View style={[styles.statusDot, { backgroundColor: colors.secondary }]} />
                    <Text style={[styles.statusText, { color: colors.text }]} numberOfLines={1}>
                        {radiusLabel}
                    </Text>
                </View>
            </View>

            {/* Map Controls */}
            <View style={styles.controlsCol}>
                <View style={[styles.zoomBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <TouchableOpacity style={[styles.zoomBtn, { borderBottomColor: colors.border }]} onPress={() => mapRef.current?.zoomIn()}>
                        <Plus size={17} color={colors.text} />
                    </TouchableOpacity>
                    <TouchableOpacity style={styles.zoomBtn} onPress={() => mapRef.current?.zoomOut()}>
                        <Minus size={17} color={colors.text} />
                    </TouchableOpacity>
                </View>

                <TouchableOpacity
                    style={[styles.recenterBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    onPress={() => {
                        setManualPinId(null);
                        setTooltipDismissed(false);
                        if (mapRef.current && userCoords) {
                            mapRef.current.setView([userCoords.latitude, userCoords.longitude], 14);
                        }
                        onRecenter?.();
                    }}
                >
                    <Crosshair size={17} color={colors.primary} />
                </TouchableOpacity>
            </View>

            {/* Fallback compact tooltip overlay if Leaflet is still loading */}
            {!leafletReady && activeTooltipPin && (
                <View style={[styles.fallbackTooltip, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <View style={{ flex: 1 }}>
                        <Text style={[styles.ttTitle, { color: colors.text }]} numberOfLines={1}>{activeTooltipPin.title}</Text>
                        <Text style={[styles.ttDesc, { color: colors.textSecondary }]} numberOfLines={2}>{activeTooltipPin.subtitle}</Text>
                    </View>
                    <TouchableOpacity
                        style={[styles.ttMoreBtn, { backgroundColor: colors.primary }]}
                        onPress={() => onOpenPin?.(activeTooltipPin)}
                    >
                        <Text style={styles.ttMoreText}>View More</Text>
                        <ArrowRight size={13} color="#FFFFFF" />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => setTooltipDismissed(true)} style={{ padding: 4 }}>
                        <X size={15} color={colors.textSecondary} />
                    </TouchableOpacity>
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
        borderWidth: 1,
    },
    topRow: {
        position: 'absolute',
        top: 12,
        left: 12,
        right: 12,
        flexDirection: 'row',
        alignItems: 'center',
        zIndex: 20,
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
    },
    statusDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    statusText: {
        fontSize: 12,
        fontWeight: '600',
    },
    controlsCol: {
        position: 'absolute',
        right: 12,
        top: 12,
        gap: 8,
        alignItems: 'center',
        zIndex: 20,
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
    },
    fallbackTooltip: {
        position: 'absolute',
        bottom: 28,
        left: 14,
        right: 14,
        borderRadius: 16,
        borderWidth: 1,
        padding: 12,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        zIndex: 25,
    },
    ttTitle: {
        fontSize: 13.5,
        fontWeight: '700',
    },
    ttDesc: {
        fontSize: 12,
        marginTop: 2,
    },
    ttMoreBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        borderRadius: 9999,
        paddingHorizontal: 12,
        paddingVertical: 7,
    },
    ttMoreText: {
        color: '#FFFFFF',
        fontSize: 12,
        fontWeight: '700',
    },
});
