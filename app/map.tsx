import * as Location from 'expo-location';
import { useFocusEffect, useRouter } from 'expo-router';
import { Bell, BellRing, Compass, Lock, MapPin, Search, X } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    ActivityIndicator,
    Image,
    Platform,
    ScrollView,
    StyleSheet,
    Text,
    TouchableOpacity,
    useWindowDimensions,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppTextInput from '../components/AppTextInput';
import DesktopNavbar from '../components/DesktopNavbar';
import FloatingDock from '../components/FloatingDock';
import LiveMapCanvas, { MapPinItem } from '../components/LiveMapCanvas';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { Complaint, Item, searchComplaints, searchReportedItems } from '../store';

type MapFilter = 'ALL' | 'LOST' | 'FOUND' | 'BOUNTY';

function parseFirstImage(raw: any, fallbackUri?: string): string | undefined {
    try {
        if (Array.isArray(raw) && raw.length > 0) return raw[0];
        if (typeof raw === 'string' && raw.trim()) {
            if (raw.trim().startsWith('[')) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.length > 0) return parsed[0];
            } else {
                return raw;
            }
        }
    } catch {}
    return fallbackUri;
}

export default function NearbyMapScreen() {
    const router = useRouter();
    const { colors } = useTheme();
    const { token, user } = useAuth();
    const { width, height } = useWindowDimensions();
    const isDesktopWeb = Platform.OS === 'web' && width >= 960;
    const isLoggedIn = Boolean(token && user);

    const [filter, setFilter] = useState<MapFilter>('ALL');
    const [query, setQuery] = useState('');
    const [loading, setLoading] = useState(true);
    const [items, setItems] = useState<Item[]>([]);
    const [complaints, setComplaints] = useState<Complaint[]>([]);
    const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
    const [userCoords, setUserCoords] = useState<{ latitude: number; longitude: number } | null>(null);
    const [unreadNotifications, setUnreadNotifications] = useState(0);

    const loadCoords = useCallback(async () => {
        try {
            if (Platform.OS === 'web') {
                if (typeof navigator !== 'undefined' && navigator.geolocation) {
                    return await new Promise<{ latitude: number; longitude: number } | null>((resolve) => {
                        navigator.geolocation.getCurrentPosition(
                            (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude }),
                            () => resolve(null),
                            { enableHighAccuracy: false, timeout: 4000, maximumAge: 60000 }
                        );
                    });
                }
                return null;
            }
            const perm = await Location.getForegroundPermissionsAsync();
            if (perm.status !== 'granted') return null;
            const loc = (await Location.getLastKnownPositionAsync({})) || (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null));
            return loc ? { latitude: loc.coords.latitude, longitude: loc.coords.longitude } : null;
        } catch {
            return null;
        }
    }, []);

    const fetchData = useCallback(async (qText = query) => {
        setLoading(true);
        try {
            const coords = await loadCoords();
            if (coords) setUserCoords(coords);
            const [reported, lost] = await Promise.all([
                searchReportedItems(qText, undefined, undefined, coords?.latitude, coords?.longitude),
                searchComplaints(qText, undefined, undefined, coords?.latitude, coords?.longitude),
            ]);
            setItems(reported);
            setComplaints(lost);
        } finally {
            setLoading(false);
        }
    }, [loadCoords, query]);

    useFocusEffect(
        useCallback(() => {
            fetchData(query);
            if (token) {
                fetch(`${API_URL}/notifications/unread-count`, { headers: { Authorization: `Bearer ${token}` } })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d) => {
                        if (d && typeof d.count === 'number') setUnreadNotifications(d.count);
                    })
                    .catch(() => {});
            }
        }, [token])
    );

    useEffect(() => {
        const t = setTimeout(() => fetchData(query), 350);
        return () => clearTimeout(t);
    }, [query]);

    const resolvedUserCoords = useMemo(() => {
        if (userCoords) return userCoords;
        if (typeof user?.latitude === 'number' && typeof user?.longitude === 'number') {
            return { latitude: user.latitude, longitude: user.longitude };
        }
        return null;
    }, [userCoords, user?.latitude, user?.longitude]);

    const pins = useMemo<MapPinItem[]>(() => {
        const lostPins: MapPinItem[] = complaints
            .filter((c) => typeof c.latitude === 'number' && typeof c.longitude === 'number')
            .map((c: any) => ({
                id: c.id,
                kind: 'LOST',
                title: c.name,
                subtitle: c.description,
                location: c.location,
                latitude: c.latitude as number,
                longitude: c.longitude as number,
                reporterLatitude: typeof c.reporterLatitude === 'number' ? c.reporterLatitude : undefined,
                reporterLongitude: typeof c.reporterLongitude === 'number' ? c.reporterLongitude : undefined,
                cashPrize: c.cashPrize,
                distanceKm: typeof c.distanceKm === 'number' ? c.distanceKm : undefined,
                imageUri: parseFirstImage(c.imageUris),
                raw: c,
            }));

        const foundPins: MapPinItem[] = items
            .filter((i) => typeof i.latitude === 'number' && typeof i.longitude === 'number')
            .map((i: any) => ({
                id: i.id,
                kind: 'FOUND',
                title: i.name,
                subtitle: i.description,
                location: i.location,
                latitude: i.latitude as number,
                longitude: i.longitude as number,
                reporterLatitude: typeof i.reporterLatitude === 'number' ? i.reporterLatitude : undefined,
                reporterLongitude: typeof i.reporterLongitude === 'number' ? i.reporterLongitude : undefined,
                distanceKm: typeof i.distanceKm === 'number' ? i.distanceKm : undefined,
                imageUri: parseFirstImage(i.imageUris, i.imageUri),
                raw: i,
            }));

        if (filter === 'LOST') return lostPins;
        if (filter === 'FOUND') return foundPins;
        if (filter === 'BOUNTY') return lostPins.filter((p) => Boolean(p.cashPrize?.trim()));
        return [...lostPins, ...foundPins];
    }, [complaints, items, filter]);

    const activePin = useMemo(() => {
        return pins.find((p) => p.id === selectedPinId) || pins[0] || null;
    }, [pins, selectedPinId]);

    const openPinDetail = useCallback((pin: MapPinItem) => {
        if (pin.kind === 'FOUND') {
            router.push(`/victim/claim/${pin.id}` as never);
        } else {
            router.push({ pathname: '/founder/complaint-detail', params: { id: pin.id } } as never);
        }
    }, [router]);

    const openActivePin = () => {
        if (!activePin) return;
        openPinDetail(activePin);
    };

    const mapHeight = isDesktopWeb ? Math.max(500, height - 160) : Math.max(380, Math.min(520, height * 0.54));

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={isDesktopWeb ? ['bottom'] : ['top']}>
            {isDesktopWeb ? (
                <DesktopNavbar
                    activeRoute="map"
                    searchQuery={query}
                    onSearchChange={setQuery}
                    onSearchSubmit={() => fetchData(query)}
                    searchPlaceholder="Search map locations or items..."
                    unreadNotifications={unreadNotifications}
                />
            ) : (
                <View style={[styles.airyHeader, { backgroundColor: colors.background }]}>
                    <View style={styles.brandLeft}>
                        <View style={[styles.brandCircle, { backgroundColor: colors.primary }]}>
                            <Compass size={20} color="#FFFFFF" />
                        </View>
                        <View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Text style={[styles.brandTitle, { color: colors.text }]}>FindMyThing</Text>
                                <View style={[styles.tagPill, { backgroundColor: colors.surfaceVariant }]}>
                                    <Text style={[styles.tagPillText, { color: colors.primary }]}>Map</Text>
                                </View>
                            </View>
                            <Text style={[styles.brandSub, { color: colors.textSecondary }]}>
                                {pins.length} nearby pins plotted
                            </Text>
                        </View>
                    </View>

                    <TouchableOpacity
                        style={[styles.bellBtn, { backgroundColor: colors.surface }]}
                        onPress={() =>
                            isLoggedIn
                                ? router.push('/notifications' as never)
                                : router.push({ pathname: '/auth/login', params: { redirect: '/notifications' } } as never)
                        }
                    >
                        <Bell size={19} color={colors.text} />
                        {unreadNotifications > 0 && <View style={[styles.bellDot, { backgroundColor: colors.error }]} />}
                    </TouchableOpacity>
                </View>
            )}

            <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={[
                    styles.scrollContent,
                    isDesktopWeb && styles.desktopContainer,
                    !isDesktopWeb && { paddingBottom: 112 },
                ]}
                showsVerticalScrollIndicator={false}
            >
                {/* Floating Search + Category Filter Chips */}
                <View style={styles.filterOverlayBar}>
                    {!isDesktopWeb && (
                        <View style={[styles.searchPill, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            <Search size={18} color={colors.primary} />
                            <AppTextInput
                                style={[styles.searchInput, { color: colors.text }]}
                                placeholder="Search location or item..."
                                value={query}
                                onChangeText={setQuery}
                                returnKeyType="search"
                                onSubmitEditing={() => fetchData(query)}
                            />
                            {!!query && (
                                <TouchableOpacity onPress={() => setQuery('')}>
                                    <X size={16} color={colors.textSecondary} />
                                </TouchableOpacity>
                            )}
                        </View>
                    )}

                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipsRow}>
                        {([
                            { id: 'ALL', label: `All (${pins.length})` },
                            { id: 'LOST', label: 'Lost' },
                            { id: 'FOUND', label: 'Found' },
                            { id: 'BOUNTY', label: 'Rewards' },
                        ] as { id: MapFilter; label: string }[]).map((chip) => {
                            const active = filter === chip.id;
                            return (
                                <TouchableOpacity
                                    key={chip.id}
                                    onPress={() => setFilter(chip.id)}
                                    style={[
                                        styles.chipBtn,
                                        {
                                            backgroundColor: active ? colors.primary : colors.surface,
                                            borderColor: active ? colors.primary : colors.border,
                                        },
                                    ]}
                                >
                                    <Text style={{ color: active ? '#FFFFFF' : colors.text, fontSize: 12.5, fontWeight: '600' }}>
                                        {chip.label}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}
                    </ScrollView>
                </View>

                <View style={isDesktopWeb ? styles.desktopSplit : styles.mobileMapWrap}>
                    <View style={isDesktopWeb ? { flex: 7 } : undefined}>
                        <LiveMapCanvas
                            pins={pins}
                            selectedId={activePin?.id || null}
                            onSelectPin={(pin) => setSelectedPinId(pin.id)}
                            onOpenPin={openPinDetail}
                            userCoords={resolvedUserCoords}
                            height={mapHeight}
                            radiusLabel={`${pins.length} mapped reports`}
                            onRecenter={() => fetchData(query)}
                            showSequentialTooltip
                        />
                    </View>

                    {/* Preview Sheet / Side Card */}
                    <View style={isDesktopWeb ? { flex: 5 } : styles.sheetWrap}>
                        {loading ? (
                            <View style={[styles.previewCard, { backgroundColor: colors.surface, borderColor: colors.border, alignItems: 'center', paddingVertical: 28 }]}>
                                <ActivityIndicator color={colors.primary} />
                            </View>
                        ) : activePin ? (
                            <View style={[styles.previewCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                {!isDesktopWeb && <View style={[styles.handle, { backgroundColor: colors.border }]} />}

                                <View style={styles.previewBody}>
                                    {activePin.kind === 'FOUND' ? (
                                        <View style={[styles.previewThumb, { backgroundColor: colors.surfaceContainer, alignItems: 'center', justifyContent: 'center' }]}>
                                            <Lock size={20} color={colors.textSecondary} />
                                        </View>
                                    ) : activePin.imageUri ? (
                                        <Image source={{ uri: activePin.imageUri }} style={styles.previewThumb} resizeMode="cover" />
                                    ) : (
                                        <View style={[styles.previewThumb, { backgroundColor: colors.surfaceContainer, alignItems: 'center', justifyContent: 'center' }]}>
                                            <MapPin size={20} color={colors.primary} />
                                        </View>
                                    )}

                                    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                        <View style={styles.previewTopRow}>
                                            <View
                                                style={[
                                                    styles.badgePill,
                                                    {
                                                        backgroundColor: activePin.cashPrize
                                                            ? colors.bountyContainer
                                                            : activePin.kind === 'FOUND'
                                                                ? colors.surfaceVariant
                                                                : colors.errorContainer,
                                                    },
                                                ]}
                                            >
                                                <Text
                                                    style={[
                                                        styles.badgeText,
                                                        {
                                                            color: activePin.cashPrize
                                                                ? colors.bountyText
                                                                : activePin.kind === 'FOUND'
                                                                    ? colors.primary
                                                                    : colors.errorText,
                                                        },
                                                    ]}
                                                >
                                                    {activePin.cashPrize ? `${activePin.cashPrize} Reward` : activePin.kind === 'FOUND' ? 'Found • Verify Owner' : 'Lost Alert'}
                                                </Text>
                                            </View>

                                            {typeof activePin.distanceKm === 'number' && (
                                                <Text style={[styles.distText, { color: colors.textSecondary }]}>
                                                    {activePin.distanceKm < 1 ? `${Math.round(activePin.distanceKm * 1000)} m` : `${activePin.distanceKm.toFixed(1)} km`}
                                                </Text>
                                            )}
                                        </View>

                                        <Text style={[styles.previewTitle, { color: colors.text }]} numberOfLines={1}>
                                            {activePin.title}
                                        </Text>
                                        <Text style={[styles.previewLoc, { color: colors.textSecondary }]} numberOfLines={2}>
                                            {activePin.location}
                                        </Text>
                                    </View>
                                </View>

                                <View style={styles.previewFooter}>
                                    <TouchableOpacity
                                        style={[styles.primaryCta, { backgroundColor: colors.primary }]}
                                        onPress={openActivePin}
                                    >
                                        <Text style={styles.primaryCtaText}>
                                            {activePin.kind === 'FOUND' ? 'Claim Item' : 'View Details & Tip'}
                                        </Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        style={[styles.alertIconBtn, { backgroundColor: colors.surfaceLow, borderColor: colors.border }]}
                                        onPress={() =>
                                            isLoggedIn
                                                ? router.push('/notifications' as never)
                                                : router.push({ pathname: '/auth/login', params: { redirect: '/notifications' } } as never)
                                        }
                                    >
                                        <BellRing size={18} color={colors.primary} />
                                    </TouchableOpacity>
                                </View>
                            </View>
                        ) : (
                            <View style={[styles.previewCard, { backgroundColor: colors.surface, borderColor: colors.border, alignItems: 'center', paddingVertical: 24 }]}>
                                <Text style={[styles.previewTitle, { color: colors.text }]}>No mapped pins in this filter</Text>
                                <Text style={[styles.previewLoc, { color: colors.textSecondary, textAlign: 'center', marginTop: 4 }]}>
                                    Items submitted with map coordinates appear here automatically.
                                </Text>
                            </View>
                        )}
                    </View>
                </View>
            </ScrollView>

            <FloatingDock activeTab="map" />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    airyHeader: {
        paddingHorizontal: 16,
        paddingVertical: 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    brandLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    brandCircle: {
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
    },
    brandTitle: {
        fontSize: 19,
        fontWeight: '700',
    },
    tagPill: {
        borderRadius: 9999,
        paddingHorizontal: 8,
        paddingVertical: 2,
    },
    tagPillText: {
        fontSize: 10,
        fontWeight: '700',
    },
    brandSub: {
        fontSize: 11,
        marginTop: 1,
    },
    bellBtn: {
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.06,
        shadowRadius: 10,
        elevation: 2,
        position: 'relative',
    },
    bellDot: {
        position: 'absolute',
        top: 9,
        right: 10,
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    scrollContent: {
        paddingHorizontal: 16,
        gap: 12,
    },
    desktopContainer: {
        maxWidth: 1280,
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: 24,
        paddingTop: 20,
        paddingBottom: 32,
    },
    filterOverlayBar: {
        gap: 10,
    },
    searchPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        borderRadius: 9999,
        borderWidth: 1,
        paddingHorizontal: 13,
        height: 42,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.05,
        shadowRadius: 12,
        elevation: 2,
    },
    searchInput: {
        flex: 1,
        fontSize: 13,
        height: '100%',
    },
    chipsRow: {
        gap: 8,
    },
    chipBtn: {
        borderRadius: 9999,
        borderWidth: 1,
        paddingHorizontal: 14,
        paddingVertical: 7,
    },
    mobileMapWrap: {
        gap: 0,
    },
    desktopSplit: {
        flexDirection: 'row',
        gap: 20,
        alignItems: 'flex-start',
    },
    sheetWrap: {
        marginTop: -18,
        zIndex: 10,
    },
    previewCard: {
        borderRadius: 22,
        borderWidth: 1,
        padding: 16,
        gap: 12,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.1,
        shadowRadius: 24,
        elevation: 5,
    },
    handle: {
        width: 40,
        height: 4,
        borderRadius: 2,
        alignSelf: 'center',
        marginBottom: 2,
    },
    previewBody: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
    },
    previewThumb: {
        width: 76,
        height: 76,
        borderRadius: 14,
    },
    previewTopRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
    },
    badgePill: {
        borderRadius: 9999,
        paddingHorizontal: 8,
        paddingVertical: 3,
    },
    badgeText: {
        fontSize: 10,
        fontWeight: '700',
    },
    distText: {
        fontSize: 11,
    },
    previewTitle: {
        fontSize: 14.5,
        fontWeight: '700',
    },
    previewLoc: {
        fontSize: 12,
        lineHeight: 17,
    },
    previewFooter: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    primaryCta: {
        flex: 1,
        borderRadius: 9999,
        paddingVertical: 10,
        alignItems: 'center',
        justifyContent: 'center',
    },
    primaryCtaText: {
        color: '#FFFFFF',
        fontSize: 13,
        fontWeight: '700',
    },
    alertIconBtn: {
        width: 44,
        height: 44,
        borderRadius: 22,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
});
