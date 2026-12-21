import * as Location from 'expo-location';
import { useFocusEffect, useRouter } from 'expo-router';
import {
    AlertCircle,
    ArrowRight,
    Award,
    ChevronDown,
    ChevronUp,
    Compass,
    HandHeart,
    Lock,
    Map as MapIcon,
    MapPin,
    Navigation,
    PackageCheck,
    Plus,
    Search,
    ShieldCheck,
    SlidersHorizontal,
    X,
} from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Animated,
    FlatList,
    Image,
    Linking,
    Modal,
    PanResponder,
    Platform,
    Pressable,
    RefreshControl,
    ScrollView,
    StyleSheet,
    Text,
    TouchableOpacity,
    useWindowDimensions,
    View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import AppTextInput from '../components/AppTextInput';
import DesktopNavbar from '../components/DesktopNavbar';
import FloatingDock from '../components/FloatingDock';
import LiveMapCanvas, { MapPinItem } from '../components/LiveMapCanvas';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { Complaint, Item, searchComplaints, searchReportedItems } from '../store';
import { showAlert } from '../utils/alert';
import { wakeUpServer } from '../utils/serverWakeUp';

type HomeFilter = 'ALL' | 'LOST' | 'FOUND' | 'BOUNTY';
type FilterScope = 'RADIUS' | 'COMMUNITY' | 'ORGANIZATION';

interface UnifiedListing {
    key: string;
    id: string;
    kind: 'LOST' | 'FOUND';
    title: string;
    description: string;
    location: string;
    category?: string;
    date?: string;
    distanceKm?: number;
    latitude?: number;
    longitude?: number;
    reporterLatitude?: number;
    reporterLongitude?: number;
    cashPrize?: string;
    status?: string;
    imageUri?: string;
    exposePhoneNumber?: boolean;
    contactInfo?: string;
    raw: any;
}

const CATEGORIES = [
    'All',
    'Electronics',
    'Clothing & Accessories',
    'Wallets & Purses',
    'Keys',
    'Documents & IDs',
    'Bags & Luggage',
    'Jewelry',
    'Books & Stationery',
    'Sports Equipment',
    'Pet',
    'Other',
];

const RADIUS_OPTIONS = ['All', '1', '2', '5', '10', '100', '250', '500'];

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

export default function LandingScreen() {
    const router = useRouter();
    const { colors } = useTheme();
    const { token, user } = useAuth();
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const isDesktopWeb = Platform.OS === 'web' && width >= 960;
    const isLoggedIn = Boolean(token && user);

    const [activeFilter, setActiveFilter] = useState<HomeFilter>('ALL');
    const [reportedItems, setReportedItems] = useState<Item[]>([]);
    const [complaints, setComplaints] = useState<Complaint[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);

    const [searchQuery, setSearchQuery] = useState('');
    const [showFilters, setShowFilters] = useState(false);
    const [headerFilterVisible, setHeaderFilterVisible] = useState(false);
    const [headerBottomY, setHeaderBottomY] = useState(() => insets.top + 62);
    const [filterType, setFilterType] = useState<FilterScope>('RADIUS');
    const [filterRadius, setFilterRadius] = useState('All');
    const [selectedCategory, setSelectedCategory] = useState('All');
    const [selectedCommunity, setSelectedCommunity] = useState<any | null>(null);
    const [selectedOrg, setSelectedOrg] = useState<any | null>(null);
    const [comms, setComms] = useState<any[]>([]);
    const [orgs, setOrgs] = useState<any[]>([]);

    const [unreadNotifications, setUnreadNotifications] = useState(0);
    const [locationHint, setLocationHint] = useState<string | null>(null);
    const [locationIssue, setLocationIssue] = useState<'services_disabled' | 'permission_denied' | 'unavailable' | null>(null);
    const [userCoords, setUserCoords] = useState<{ latitude: number; longitude: number } | null>(null);
    const [selectedPinId, setSelectedPinId] = useState<string | null>(null);

    const navLockRef = useRef(false);
    const cachedCoordsRef = useRef<{ lat?: number; lng?: number; fetchedAt: number }>({ fetchedAt: 0 });
    const searchDidMountRef = useRef(false);

    // Mobile Rapido-style draggable bottom sheet state & snap points
    const [stageHeight, setStageHeight] = useState(() => Math.max(460, height - 110));
    const [sheetMode, setSheetMode] = useState<'EXPANDED' | 'SPLIT' | 'FULL_MAP'>('SPLIT');
    const dockClearance = Math.max(82, insets.bottom + 76);
    const expandedTop = 10;
    const splitTop = Math.max(210, Math.min(340, Math.round(stageHeight * 0.42)));
    const fullMapTop = Math.max(splitTop + 110, stageHeight - dockClearance - 54);
    const snapBoundsRef = useRef({ expandedTop, splitTop, fullMapTop });
    snapBoundsRef.current = { expandedTop, splitTop, fullMapTop };

    const sheetTopAnim = useRef(new Animated.Value(splitTop)).current;
    const currentSheetTopRef = useRef(splitTop);
    const dragStartTopRef = useRef(splitTop);
    const listScrollYRef = useRef(0);
    const sheetModeRef = useRef(sheetMode);
    sheetModeRef.current = sheetMode;

    useEffect(() => {
        const listenerId = sheetTopAnim.addListener(({ value }) => {
            currentSheetTopRef.current = value;
        });
        return () => sheetTopAnim.removeListener(listenerId);
    }, [sheetTopAnim]);

    const snapSheetTo = useCallback((mode: 'EXPANDED' | 'SPLIT' | 'FULL_MAP') => {
        const { expandedTop: eTop, splitTop: sTop, fullMapTop: fTop } = snapBoundsRef.current;
        const target = mode === 'FULL_MAP' ? fTop : mode === 'EXPANDED' ? eTop : sTop;
        sheetModeRef.current = mode;
        setSheetMode(mode);
        Animated.spring(sheetTopAnim, {
            toValue: target,
            useNativeDriver: true,
            damping: 28,
            stiffness: 280,
            mass: 0.85,
            overshootClamping: true,
        }).start(({ finished }) => {
            if (finished) {
                currentSheetTopRef.current = target;
            }
        });
    }, [sheetTopAnim]);

    const settleSheetGesture = useCallback((dy: number, vy: number, allowTapToggle: boolean) => {
        const { expandedTop: eTop, splitTop: sTop, fullMapTop: fTop } = snapBoundsRef.current;
        const current = currentSheetTopRef.current;
        if (allowTapToggle && Math.abs(dy) < 6) {
            snapSheetTo(sheetModeRef.current === 'FULL_MAP' ? 'SPLIT' : 'FULL_MAP');
            return;
        }
        if (vy > 0.35) {
            snapSheetTo(current > sTop - 16 ? 'FULL_MAP' : 'SPLIT');
            return;
        }
        if (vy < -0.35) {
            snapSheetTo(current > sTop + 24 ? 'SPLIT' : 'EXPANDED');
            return;
        }
        const distToFull = Math.abs(current - fTop);
        const distToSplit = Math.abs(current - sTop);
        const distToExpanded = Math.abs(current - eTop);
        if (distToFull <= distToSplit && distToFull <= distToExpanded) {
            snapSheetTo('FULL_MAP');
        } else if (distToExpanded < distToSplit) {
            snapSheetTo('EXPANDED');
        } else {
            snapSheetTo('SPLIT');
        }
    }, [snapSheetTo]);

    useEffect(() => {
        const target = sheetModeRef.current === 'FULL_MAP'
            ? fullMapTop
            : sheetModeRef.current === 'EXPANDED'
                ? expandedTop
                : splitTop;
        sheetTopAnim.setValue(target);
        currentSheetTopRef.current = target;
    }, [stageHeight]);

    const sheetPanResponder = useRef(
        PanResponder.create({
            onStartShouldSetPanResponder: () => true,
            onMoveShouldSetPanResponder: (_, gesture) => Math.abs(gesture.dy) > 3,
            onPanResponderGrant: () => {
                sheetTopAnim.stopAnimation((val) => {
                    const startVal = typeof val === 'number' ? val : currentSheetTopRef.current;
                    dragStartTopRef.current = startVal;
                    currentSheetTopRef.current = startVal;
                });
            },
            onPanResponderMove: (_, gesture) => {
                const { expandedTop: eTop, fullMapTop: fTop } = snapBoundsRef.current;
                const clamped = Math.max(eTop, Math.min(fTop, dragStartTopRef.current + gesture.dy));
                currentSheetTopRef.current = clamped;
                sheetTopAnim.setValue(clamped);
            },
            onPanResponderRelease: (_, gesture) => {
                settleSheetGesture(gesture.dy, gesture.vy, Math.abs(gesture.dx) < 6);
            },
            onPanResponderTerminate: (_, gesture) => {
                settleSheetGesture(gesture.dy, gesture.vy, false);
            },
        })
    ).current;

    // Allows dragging down right from the expanded list (at scroll top) to show the full map,
    // and dragging up smoothly from SPLIT mode without fighting FlatList momentum.
    const listSheetPanResponder = useRef(
        PanResponder.create({
            onMoveShouldSetPanResponderCapture: (_, gesture) => {
                const isVertical = Math.abs(gesture.dy) > 8 && Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.25;
                if (!isVertical) return false;
                const mode = sheetModeRef.current;
                if (mode === 'FULL_MAP') return gesture.dy < -8;
                if (mode === 'SPLIT') return true;
                // EXPANDED: capture downward pull only when scrolled to the very top item
                return listScrollYRef.current <= 2 && gesture.dy > 8;
            },
            onPanResponderGrant: () => {
                sheetTopAnim.stopAnimation((val) => {
                    const startVal = typeof val === 'number' ? val : currentSheetTopRef.current;
                    dragStartTopRef.current = startVal;
                    currentSheetTopRef.current = startVal;
                });
            },
            onPanResponderMove: (_, gesture) => {
                const { expandedTop: eTop, fullMapTop: fTop } = snapBoundsRef.current;
                const clamped = Math.max(eTop, Math.min(fTop, dragStartTopRef.current + gesture.dy));
                currentSheetTopRef.current = clamped;
                sheetTopAnim.setValue(clamped);
            },
            onPanResponderRelease: (_, gesture) => {
                const { expandedTop: eTop, splitTop: sTop, fullMapTop: fTop } = snapBoundsRef.current;
                const current = currentSheetTopRef.current;
                // When user intentionally pulls down from the top of the expanded list, go straight to FULL_MAP on a strong pull
                if (sheetModeRef.current === 'EXPANDED' && (gesture.vy > 0.55 || current > sTop + 40)) {
                    snapSheetTo('FULL_MAP');
                    return;
                }
                settleSheetGesture(gesture.dy, gesture.vy, false);
            },
            onPanResponderTerminate: (_, gesture) => {
                settleSheetGesture(gesture.dy, gesture.vy, false);
            },
        })
    ).current;

    useEffect(() => {
        wakeUpServer();
    }, []);

    useEffect(() => {
        if (!token) {
            setComms([]);
            setOrgs([]);
            if (filterType !== 'RADIUS') setFilterType('RADIUS');
            setSelectedCommunity(null);
            setSelectedOrg(null);
            setUnreadNotifications(0);
            return;
        }
        fetch(`${API_URL}/users/me/communities`, { headers: { Authorization: `Bearer ${token}` } })
            .then(async (r) => (r.ok ? r.json() : []))
            .then((d) => setComms(Array.isArray(d) ? d : []))
            .catch(() => {});
        fetch(`${API_URL}/users/me/orgs`, { headers: { Authorization: `Bearer ${token}` } })
            .then(async (r) => (r.ok ? r.json() : []))
            .then((d) => setOrgs(Array.isArray(d) ? d : []))
            .catch(() => {});
        fetch(`${API_URL}/notifications/unread-count`, { headers: { Authorization: `Bearer ${token}` } })
            .then(async (r) => (r.ok ? r.json() : null))
            .then((d) => {
                if (d && typeof d.count === 'number') setUnreadNotifications(d.count);
            })
            .catch(() => {});
    }, [token]);

    const getDeviceCoords = useCallback(async (forcePrompt = false): Promise<{
        lat?: number;
        lng?: number;
        issue?: 'services_disabled' | 'permission_denied' | 'unavailable';
    }> => {
        if (!forcePrompt && cachedCoordsRef.current.lat !== undefined && Date.now() - cachedCoordsRef.current.fetchedAt < 60000) {
            return { lat: cachedCoordsRef.current.lat, lng: cachedCoordsRef.current.lng };
        }
        try {
            if (Platform.OS === 'web') {
                if (typeof navigator !== 'undefined' && navigator.geolocation) {
                    const res = await new Promise<{ lat?: number; lng?: number; issue?: 'services_disabled' | 'permission_denied' }>((resolve) => {
                        navigator.geolocation.getCurrentPosition(
                            (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
                            (err) => resolve({ issue: err?.code === 1 ? 'permission_denied' : 'services_disabled' }),
                            { enableHighAccuracy: false, timeout: 5000, maximumAge: 60000 }
                        );
                    });
                    if (res.lat !== undefined && res.lng !== undefined) {
                        cachedCoordsRef.current = { lat: res.lat, lng: res.lng, fetchedAt: Date.now() };
                        setUserCoords({ latitude: res.lat, longitude: res.lng });
                    }
                    return res;
                }
                return { issue: 'unavailable' };
            }

            const servicesEnabled = await Location.hasServicesEnabledAsync();
            if (!servicesEnabled) return { issue: 'services_disabled' };

            const perm = forcePrompt
                ? await Location.requestForegroundPermissionsAsync()
                : await Location.getForegroundPermissionsAsync();
            if (perm.status !== 'granted') return { issue: 'permission_denied' };

            let loc = null;
            try {
                loc = await Location.getLastKnownPositionAsync({});
                if (!loc) loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
            } catch {}
            if (loc) {
                cachedCoordsRef.current = { lat: loc.coords.latitude, lng: loc.coords.longitude, fetchedAt: Date.now() };
                setUserCoords({ latitude: loc.coords.latitude, longitude: loc.coords.longitude });
                return { lat: loc.coords.latitude, lng: loc.coords.longitude };
            }
            return { issue: 'unavailable' };
        } catch {
            return { issue: 'unavailable' };
        }
    }, []);

    const fetchFeed = useCallback(async (overrides?: {
        q?: string;
        type?: FilterScope;
        radius?: string;
        category?: string;
        community?: any;
        org?: any;
        promptLocation?: boolean;
        silent?: boolean;
    }) => {
        const activeType = overrides?.type ?? filterType;
        const activeRadius = overrides?.radius ?? filterRadius;
        const activeCategory = overrides?.category ?? selectedCategory;
        const activeCommunity = overrides?.community !== undefined ? overrides.community : selectedCommunity;
        const activeOrg = overrides?.org !== undefined ? overrides.org : selectedOrg;
        const q = overrides?.q !== undefined ? overrides.q : searchQuery;

        if (!overrides?.silent) setLoading(true);
        setLocationHint(null);
        setLocationIssue(null);

        try {
            let lat: number | undefined;
            let lng: number | undefined;
            let radiusNum: number | undefined;

            if (activeType === 'RADIUS') {
                if (activeRadius !== 'All') radiusNum = parseFloat(activeRadius);
                const coords = await getDeviceCoords(Boolean(overrides?.promptLocation));
                lat = coords.lat;
                lng = coords.lng;
                if (activeRadius !== 'All' && (lat === undefined || lng === undefined)) {
                    const issue = coords.issue || 'services_disabled';
                    setLocationIssue(issue);
                    setLocationHint(
                        issue === 'permission_denied'
                            ? 'Location permission is off. Enable location to filter by distance.'
                            : 'Device location is off. Turn on location to filter by distance.'
                    );
                    if (overrides?.promptLocation) {
                        showAlert(
                            'Turn On Location',
                            Platform.OS === 'web'
                                ? 'Location access is off or blocked. Enable location in browser settings to filter nearby items.'
                                : 'Your location is turned off. Turn on location to filter nearby items.',
                            [
                                { text: 'Not Now', style: 'cancel' },
                                { text: 'Turn On Location', onPress: () => requestTurnOnLocation(issue) },
                            ]
                        );
                    }
                }
            }

            const commId = activeType === 'COMMUNITY' ? activeCommunity?.id : undefined;
            const orgId = activeType === 'ORGANIZATION' ? activeOrg?.id : undefined;
            const catParam = activeCategory !== 'All' ? activeCategory : undefined;

            const [itemsData, complaintsData] = await Promise.all([
                searchReportedItems(q, commId, orgId, lat, lng, radiusNum, catParam),
                searchComplaints(q, commId, orgId, lat, lng, radiusNum, catParam),
            ]);

            setReportedItems(itemsData);
            setComplaints(complaintsData);
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [filterType, filterRadius, selectedCategory, selectedCommunity, selectedOrg, searchQuery, getDeviceCoords]);

    const requestTurnOnLocation = async (issueType?: 'services_disabled' | 'permission_denied' | 'unavailable') => {
        if (Platform.OS === 'android') {
            if (issueType === 'services_disabled') {
                try { await Location.enableNetworkProviderAsync(); } catch {}
            } else if (issueType === 'permission_denied') {
                const { status } = await Location.requestForegroundPermissionsAsync();
                if (status !== 'granted') {
                    await Linking.openSettings().catch(() => {});
                    return;
                }
            }
            await fetchFeed({ promptLocation: true });
            return;
        }
        if (Platform.OS === 'ios' && (issueType === 'permission_denied' || issueType === 'services_disabled')) {
            await Linking.openSettings().catch(() => {});
            return;
        }
        await fetchFeed({ promptLocation: true });
    };

    useFocusEffect(
        useCallback(() => {
            navLockRef.current = false;
            fetchFeed({ silent: reportedItems.length > 0 || complaints.length > 0 });
        }, [token])
    );

    useEffect(() => {
        if (!searchDidMountRef.current) {
            searchDidMountRef.current = true;
            return;
        }
        const t = setTimeout(() => {
            fetchFeed({ silent: true, q: searchQuery });
        }, 350);
        return () => clearTimeout(t);
    }, [searchQuery]);

    const navigateOnce = (target: any) => {
        if (navLockRef.current) return;
        navLockRef.current = true;
        router.push(target);
        setTimeout(() => { navLockRef.current = false; }, 700);
    };

    const bountyCount = useMemo(() => complaints.filter((c) => Boolean(c.cashPrize?.trim())).length, [complaints]);

    const resolvedUserCoords = useMemo(() => {
        if (userCoords) return userCoords;
        if (typeof user?.latitude === 'number' && typeof user?.longitude === 'number') {
            return { latitude: user.latitude, longitude: user.longitude };
        }
        return null;
    }, [userCoords, user?.latitude, user?.longitude]);

    const unifiedFeed = useMemo<UnifiedListing[]>(() => {
        const lostCards: UnifiedListing[] = complaints.map((c: any) => ({
            key: `lost-${c.id}`,
            id: c.id,
            kind: 'LOST',
            title: c.name,
            description: c.description,
            location: c.location,
            category: c.category,
            date: c.date,
            distanceKm: typeof c.distanceKm === 'number' ? c.distanceKm : undefined,
            latitude: c.latitude,
            longitude: c.longitude,
            reporterLatitude: typeof c.reporterLatitude === 'number' ? c.reporterLatitude : undefined,
            reporterLongitude: typeof c.reporterLongitude === 'number' ? c.reporterLongitude : undefined,
            cashPrize: c.cashPrize,
            status: c.status,
            imageUri: parseFirstImage(c.imageUris),
            exposePhoneNumber: c.exposePhoneNumber,
            contactInfo: c.contactInfo,
            raw: c,
        }));
        const foundCards: UnifiedListing[] = reportedItems.map((i: any) => ({
            key: `found-${i.id}`,
            id: i.id,
            kind: 'FOUND',
            title: i.name,
            description: i.description,
            location: i.location,
            category: i.category,
            date: i.date,
            distanceKm: typeof i.distanceKm === 'number' ? i.distanceKm : undefined,
            latitude: i.latitude,
            longitude: i.longitude,
            reporterLatitude: typeof i.reporterLatitude === 'number' ? i.reporterLatitude : undefined,
            reporterLongitude: typeof i.reporterLongitude === 'number' ? i.reporterLongitude : undefined,
            imageUri: parseFirstImage(i.imageUris, i.imageUri),
            raw: i,
        }));

        if (activeFilter === 'LOST') return lostCards;
        if (activeFilter === 'FOUND') return foundCards;
        if (activeFilter === 'BOUNTY') return lostCards.filter((l) => Boolean(l.cashPrize?.trim()));
        return [...lostCards, ...foundCards];
    }, [complaints, reportedItems, activeFilter]);

    const mapPins = useMemo<MapPinItem[]>(() => {
        return unifiedFeed
            .filter((item) => typeof item.latitude === 'number' && typeof item.longitude === 'number')
            .map((item) => ({
                id: item.id,
                kind: item.kind,
                title: item.title,
                subtitle: item.description,
                location: item.location,
                latitude: item.latitude as number,
                longitude: item.longitude as number,
                reporterLatitude: item.reporterLatitude,
                reporterLongitude: item.reporterLongitude,
                cashPrize: item.cashPrize,
                distanceKm: item.distanceKm,
                imageUri: item.imageUri,
                raw: item.raw,
            }));
    }, [unifiedFeed]);

    const selectedPin = useMemo(() => {
        return mapPins.find((p) => p.id === selectedPinId) || mapPins[0] || null;
    }, [mapPins, selectedPinId]);

    const openPinDetail = useCallback((pin: MapPinItem) => {
        if (pin.kind === 'FOUND') {
            navigateOnce(`/victim/claim/${pin.id}`);
        } else {
            navigateOnce({ pathname: '/founder/complaint-detail', params: { id: pin.id } });
        }
    }, []);

    const hasCustomFilter =
        filterType !== 'RADIUS' || filterRadius !== 'All' || selectedCategory !== 'All' || activeFilter !== 'ALL';

    const activeFilterSummary = () => {
        const scopeLabel =
            filterType === 'COMMUNITY' && selectedCommunity
                ? selectedCommunity.name
                : filterType === 'ORGANIZATION' && selectedOrg
                    ? selectedOrg.name
                    : filterRadius === 'All'
                        ? 'All Locations'
                        : `Within ${filterRadius} km`;
        const parts = [scopeLabel];
        if (activeFilter !== 'ALL') {
            parts.push(activeFilter === 'LOST' ? 'Lost' : activeFilter === 'FOUND' ? 'Found' : 'Rewards');
        }
        if (selectedCategory !== 'All') {
            parts.push(selectedCategory);
        }
        return parts.join(' · ');
    };

    const openListing = (item: UnifiedListing) => {
        if (item.kind === 'FOUND') {
            navigateOnce(`/victim/claim/${item.id}`);
        } else {
            navigateOnce({ pathname: '/founder/complaint-detail', params: { id: item.id } });
        }
    };

    const renderBadge = (item: UnifiedListing) => {
        if (item.kind === 'FOUND') {
            return (
                <View style={[styles.badgePill, { backgroundColor: colors.surfaceVariant }]}>
                    <PackageCheck size={12} color={colors.primary} />
                    <Text style={[styles.badgeText, { color: colors.primary }]}>Found • Verify Owner</Text>
                </View>
            );
        }
        if (item.cashPrize) {
            return (
                <View style={[styles.badgePill, { backgroundColor: colors.bountyContainer }]}>
                    <Award size={12} color={colors.bountyText} />
                    <Text style={[styles.badgeText, styles.monoText, { color: colors.bountyText }]}>{item.cashPrize} Reward</Text>
                </View>
            );
        }
        return (
            <View style={[styles.badgePill, { backgroundColor: colors.errorContainer }]}>
                <AlertCircle size={12} color={colors.errorText} />
                <Text style={[styles.badgeText, { color: colors.errorText }]}>
                    {item.status === 'NOTIFIED' ? 'Lost • Tip Sent' : 'Lost • Free'}
                </Text>
            </View>
        );
    };

    const renderMobileCard = ({ item }: { item: UnifiedListing }) => (
        <TouchableOpacity
            activeOpacity={0.9}
            onPress={() => openListing(item)}
            style={[
                styles.mobileCard,
                { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
        >
            <View style={styles.mobileCardTop}>
                {item.kind === 'FOUND' ? (
                    <View style={[styles.thumbBox, styles.hiddenPhotoBox, { backgroundColor: colors.surfaceContainer }]}>
                        <Lock size={18} color={colors.textSecondary} />
                        <Text style={[styles.hiddenPhotoText, { color: colors.textSecondary }]}>Verify</Text>
                    </View>
                ) : item.imageUri ? (
                    <Image source={{ uri: item.imageUri }} style={[styles.thumbBox, { backgroundColor: colors.surfaceLow }]} resizeMode="cover" />
                ) : (
                    <View style={[styles.thumbBox, styles.hiddenPhotoBox, { backgroundColor: colors.surfaceContainer }]}>
                        <Search size={18} color={colors.textSecondary} />
                        <Text style={[styles.hiddenPhotoText, { color: colors.textSecondary }]}>No Photo</Text>
                    </View>
                )}

                <View style={styles.mobileCardBody}>
                    <View style={styles.cardMetaTop}>
                        {renderBadge(item)}
                        {!!item.date && (
                            <Text style={[styles.timeText, { color: colors.textSecondary }]} numberOfLines={1}>
                                {item.date}
                            </Text>
                        )}
                    </View>

                    <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={1}>
                        {item.title}
                    </Text>

                    <View style={styles.locationRow}>
                        <MapPin size={14} color={colors.primary} />
                        <Text style={[styles.locationMeta, { color: colors.textSecondary }]} numberOfLines={1}>
                            {item.location}
                            {typeof item.distanceKm === 'number'
                                ? ` • ${item.distanceKm < 1 ? `${Math.round(item.distanceKm * 1000)} m` : `${item.distanceKm.toFixed(1)} km`}`
                                : ''}
                        </Text>
                    </View>
                </View>
            </View>

            <View style={styles.mobileCardFooter}>
                <View style={styles.footerTrustRow}>
                    <ShieldCheck size={14} color={colors.secondary} />
                    <Text style={[styles.footerTrustText, { color: item.kind === 'FOUND' ? colors.secondary : colors.textSecondary }]} numberOfLines={1}>
                        {item.kind === 'FOUND'
                            ? 'Answer check to claim'
                            : isLoggedIn
                                ? 'In-app verified chat & call'
                                : 'Login to message or call'}
                    </Text>
                </View>

                <View
                    style={[
                        styles.cardActionPill,
                        {
                            backgroundColor: item.kind === 'FOUND' || item.cashPrize ? colors.primary : colors.surfaceVariant,
                        },
                    ]}
                >
                    <Text
                        style={[
                            styles.cardActionText,
                            { color: item.kind === 'FOUND' || item.cashPrize ? '#FFFFFF' : colors.primary },
                        ]}
                    >
                        {item.kind === 'FOUND' ? 'Claim Item' : 'Send Tip'}
                    </Text>
                </View>
            </View>
        </TouchableOpacity>
    );

    const renderDesktopCard = ({ item }: { item: UnifiedListing }) => (
        <TouchableOpacity
            activeOpacity={0.92}
            onPress={() => openListing(item)}
            style={[styles.desktopCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
            <View style={[styles.desktopCardImageWrap, { backgroundColor: colors.surfaceContainer }]}>
                {item.kind === 'FOUND' ? (
                    <View style={styles.desktopHiddenBanner}>
                        <Lock size={24} color={colors.textSecondary} />
                        <Text style={[styles.hiddenPhotoText, { color: colors.textSecondary, marginTop: 4 }]}>
                            Photo hidden until verified
                        </Text>
                    </View>
                ) : item.imageUri ? (
                    <Image source={{ uri: item.imageUri }} style={styles.desktopCardImage} resizeMode="cover" />
                ) : (
                    <View style={styles.desktopHiddenBanner}>
                        <Search size={24} color={colors.textSecondary} />
                        <Text style={[styles.hiddenPhotoText, { color: colors.textSecondary, marginTop: 4 }]}>No Image Provided</Text>
                    </View>
                )}
                <View style={styles.floatingBadgeWrap}>{renderBadge(item)}</View>
            </View>

            <View style={styles.desktopCardBody}>
                <Text style={[styles.cardTitle, { color: colors.text }]} numberOfLines={1}>
                    {item.title}
                </Text>
                <Text style={[styles.desktopDesc, { color: colors.textSecondary }]} numberOfLines={2}>
                    {item.location} · {item.description}
                </Text>

                <View style={styles.desktopCardFooter}>
                    <Text style={[styles.monoCase, { color: colors.textSecondary }]}>
                        {item.category || (item.kind === 'FOUND' ? 'Found Report' : 'Lost Alert')}
                    </Text>
                    <View
                        style={[
                            styles.desktopOpenPill,
                            { backgroundColor: item.kind === 'FOUND' ? colors.primary : colors.surfaceVariant },
                        ]}
                    >
                        <Text style={[styles.desktopOpenText, { color: item.kind === 'FOUND' ? '#FFFFFF' : colors.primary }]}>
                            {item.kind === 'FOUND' ? 'Claim item →' : 'View details →'}
                        </Text>
                    </View>
                </View>
            </View>
        </TouchableOpacity>
    );

    const renderFilterControls = (closeFn: () => void, showHeaderRow = false) => (
        <View style={[styles.filterPanel, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            {showHeaderRow && (
                <View style={styles.filterPopupHeader}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <SlidersHorizontal size={15} color={colors.primary} />
                        <Text style={[styles.filterPopupTitle, { color: colors.text }]}>Location & Filters</Text>
                    </View>
                    <TouchableOpacity onPress={closeFn} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <X size={18} color={colors.textSecondary} />
                    </TouchableOpacity>
                </View>
            )}

            <Text style={[styles.filterLabel, { color: colors.text }]}>Listing Type</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                {([
                    { id: 'ALL', label: `All (${complaints.length + reportedItems.length})` },
                    { id: 'LOST', label: `Lost (${complaints.length})` },
                    { id: 'FOUND', label: `Found (${reportedItems.length})` },
                    { id: 'BOUNTY', label: `Rewards (${bountyCount})` },
                ] as { id: HomeFilter; label: string }[]).map((tab) => {
                    const active = activeFilter === tab.id;
                    return (
                        <TouchableOpacity
                            key={tab.id}
                            style={[
                                styles.chip,
                                {
                                    borderColor: active ? colors.primary : colors.border,
                                    backgroundColor: active ? colors.primary : colors.surfaceLow,
                                },
                            ]}
                            onPress={() => setActiveFilter(tab.id)}
                        >
                            <Text style={{ color: active ? '#FFFFFF' : colors.text, fontSize: 12, fontWeight: '600' }}>
                                {tab.label}
                            </Text>
                        </TouchableOpacity>
                    );
                })}
            </ScrollView>

            <Text style={[styles.filterLabel, { color: colors.text, marginTop: 12 }]}>Category</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                {CATEGORIES.map((cat) => {
                    const active = selectedCategory === cat;
                    return (
                        <TouchableOpacity
                            key={cat}
                            style={[
                                styles.chip,
                                {
                                    borderColor: active ? colors.primary : colors.border,
                                    backgroundColor: active ? colors.primary : colors.surfaceLow,
                                },
                            ]}
                            onPress={() => setSelectedCategory(cat)}
                        >
                            <Text style={{ color: active ? '#FFFFFF' : colors.text, fontSize: 12, fontWeight: '600' }}>{cat}</Text>
                        </TouchableOpacity>
                    );
                })}
            </ScrollView>

            <Text style={[styles.filterLabel, { color: colors.text, marginTop: 12 }]}>Search Scope</Text>
            <View style={styles.scopeRow}>
                <TouchableOpacity
                    style={[styles.scopeBtn, { borderColor: filterType === 'RADIUS' ? colors.primary : colors.border, backgroundColor: filterType === 'RADIUS' ? colors.surfaceVariant : colors.surfaceLow }]}
                    onPress={() => setFilterType('RADIUS')}
                >
                    <Text style={{ color: filterType === 'RADIUS' ? colors.primary : colors.text, fontSize: 12, fontWeight: '700' }}>Distance</Text>
                </TouchableOpacity>
                {comms.length > 0 && (
                    <TouchableOpacity
                        style={[styles.scopeBtn, { borderColor: filterType === 'COMMUNITY' ? colors.primary : colors.border, backgroundColor: filterType === 'COMMUNITY' ? colors.surfaceVariant : colors.surfaceLow }]}
                        onPress={() => setFilterType('COMMUNITY')}
                    >
                        <Text style={{ color: filterType === 'COMMUNITY' ? colors.primary : colors.text, fontSize: 12, fontWeight: '700' }}>Community</Text>
                    </TouchableOpacity>
                )}
                {orgs.length > 0 && (
                    <TouchableOpacity
                        style={[styles.scopeBtn, { borderColor: filterType === 'ORGANIZATION' ? colors.primary : colors.border, backgroundColor: filterType === 'ORGANIZATION' ? colors.surfaceVariant : colors.surfaceLow }]}
                        onPress={() => setFilterType('ORGANIZATION')}
                    >
                        <Text style={{ color: filterType === 'ORGANIZATION' ? colors.primary : colors.text, fontSize: 12, fontWeight: '700' }}>Organization</Text>
                    </TouchableOpacity>
                )}
            </View>

            {filterType === 'RADIUS' && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.chipScroll, { marginTop: 8 }]}>
                    {RADIUS_OPTIONS.map((r) => {
                        const active = filterRadius === r;
                        return (
                            <TouchableOpacity
                                key={r}
                                style={[
                                    styles.chip,
                                    {
                                        borderColor: active ? colors.primary : colors.border,
                                        backgroundColor: active ? colors.primary : colors.surfaceLow,
                                    },
                                ]}
                                onPress={() => setFilterRadius(r)}
                            >
                                <Text style={{ color: active ? '#FFFFFF' : colors.text, fontSize: 12, fontWeight: '600' }}>
                                    {r === 'All' ? 'All Locations' : `${r} km`}
                                </Text>
                            </TouchableOpacity>
                        );
                    })}
                </ScrollView>
            )}

            {filterType === 'COMMUNITY' && (
                <View style={{ marginTop: 8, gap: 6 }}>
                    {comms.map((c) => (
                        <TouchableOpacity
                            key={c.id}
                            style={[
                                styles.selectRow,
                                {
                                    borderColor: selectedCommunity?.id === c.id ? colors.primary : colors.border,
                                    backgroundColor: selectedCommunity?.id === c.id ? colors.surfaceVariant : colors.surfaceLow,
                                },
                            ]}
                            onPress={() => setSelectedCommunity(c)}
                        >
                            <Text style={{ color: selectedCommunity?.id === c.id ? colors.primary : colors.text, fontWeight: '600', fontSize: 13 }}>
                                {c.name}
                            </Text>
                        </TouchableOpacity>
                    ))}
                </View>
            )}

            {filterType === 'ORGANIZATION' && (
                <View style={{ marginTop: 8, gap: 6 }}>
                    {orgs.map((o) => (
                        <TouchableOpacity
                            key={o.id}
                            style={[
                                styles.selectRow,
                                {
                                    borderColor: selectedOrg?.id === o.id ? colors.primary : colors.border,
                                    backgroundColor: selectedOrg?.id === o.id ? colors.surfaceVariant : colors.surfaceLow,
                                },
                            ]}
                            onPress={() => setSelectedOrg(o)}
                        >
                            <Text style={{ color: selectedOrg?.id === o.id ? colors.primary : colors.text, fontWeight: '600', fontSize: 13 }}>
                                {o.name}
                            </Text>
                        </TouchableOpacity>
                    ))}
                </View>
            )}

            <View style={styles.filterActionsRow}>
                {hasCustomFilter && (
                    <TouchableOpacity
                        style={[styles.resetBtn, { borderColor: colors.border }]}
                        onPress={() => {
                            setActiveFilter('ALL');
                            setFilterType('RADIUS');
                            setFilterRadius('All');
                            setSelectedCategory('All');
                            setSelectedCommunity(null);
                            setSelectedOrg(null);
                            closeFn();
                            fetchFeed({ type: 'RADIUS', radius: 'All', category: 'All', community: null, org: null });
                        }}
                    >
                        <Text style={{ color: colors.textSecondary, fontWeight: '600', fontSize: 13 }}>Reset</Text>
                    </TouchableOpacity>
                )}
                <TouchableOpacity
                    style={[styles.applyBtn, { backgroundColor: colors.primary, flex: 1 }]}
                    onPress={() => {
                        closeFn();
                        fetchFeed({ promptLocation: filterType === 'RADIUS' && filterRadius !== 'All' });
                    }}
                >
                    <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: 13 }}>Apply Filters</Text>
                </TouchableOpacity>
            </View>
        </View>
    );

    const FilterDrawer = showFilters ? renderFilterControls(() => setShowFilters(false), false) : null;

    if (isDesktopWeb) {
        return (
            <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
                <DesktopNavbar
                    activeRoute="home"
                    locationLabel={activeFilterSummary()}
                    searchQuery={searchQuery}
                    onSearchChange={setSearchQuery}
                    onSearchSubmit={() => fetchFeed()}
                    hasCustomFilter={hasCustomFilter}
                    onFilterPress={() => setShowFilters((v) => !v)}
                    onPostPress={() => navigateOnce('/victim/search')}
                    unreadNotifications={unreadNotifications}
                />

                <ScrollView
                    style={{ flex: 1 }}
                    contentContainerStyle={styles.desktopScrollContent}
                    showsVerticalScrollIndicator={false}
                >
                    <View style={styles.desktopGrid}>
                        {/* Left 7 Columns: Feed & Filter Tiles */}
                        <View style={styles.desktopLeftCol}>
                            <View style={styles.desktopHeroRow}>
                                <View style={{ flex: 1 }}>
                                    <Text style={[styles.desktopTitle, { color: colors.text }]}>Active Nearby Reports</Text>
                                    <Text style={[styles.desktopSubtitle, { color: colors.textSecondary }]}>
                                        Browse lost complaints or claim found belongings safely with in-app verification.
                                    </Text>
                                </View>
                                <View style={[styles.activeBadge, { backgroundColor: colors.secondaryContainer }]}>
                                    <Text style={[styles.activeBadgeText, { color: colors.secondaryText }]}>
                                        {complaints.length + reportedItems.length} active
                                    </Text>
                                </View>
                            </View>

                            {FilterDrawer}

                            {locationHint && filterType === 'RADIUS' && (
                                <View style={[styles.locationBanner, { backgroundColor: colors.bountyContainer, borderColor: colors.bounty + '40' }]}>
                                    <Navigation size={15} color={colors.bounty} />
                                    <Text style={[styles.locationBannerText, { color: colors.text }]}>{locationHint}</Text>
                                    <TouchableOpacity
                                        style={[styles.turnOnBtn, { backgroundColor: colors.primary }]}
                                        onPress={() => requestTurnOnLocation(locationIssue || 'services_disabled')}
                                    >
                                        <Text style={styles.turnOnBtnText}>Turn On</Text>
                                    </TouchableOpacity>
                                </View>
                            )}

                            {/* 4 Category Filter Tiles */}
                            <View style={styles.desktopTileRow}>
                                <TouchableOpacity
                                    style={[
                                        styles.desktopTile,
                                        {
                                            backgroundColor: activeFilter === 'ALL' ? colors.primary : colors.surface,
                                            borderColor: activeFilter === 'ALL' ? colors.primary : colors.border,
                                        },
                                    ]}
                                    onPress={() => setActiveFilter('ALL')}
                                >
                                    <Compass size={19} color={activeFilter === 'ALL' ? '#FFFFFF' : colors.primary} />
                                    <Text style={[styles.tileTitle, { color: activeFilter === 'ALL' ? '#FFFFFF' : colors.text }]}>
                                        All Active
                                    </Text>
                                    <Text style={[styles.tileSub, { color: activeFilter === 'ALL' ? 'rgba(255,255,255,0.88)' : colors.textSecondary }]}>
                                        {complaints.length + reportedItems.length} cases
                                    </Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                    style={[
                                        styles.desktopTile,
                                        {
                                            backgroundColor: activeFilter === 'LOST' ? colors.primary : colors.surface,
                                            borderColor: activeFilter === 'LOST' ? colors.primary : colors.border,
                                        },
                                    ]}
                                    onPress={() => setActiveFilter('LOST')}
                                >
                                    <AlertCircle size={19} color={activeFilter === 'LOST' ? '#FFFFFF' : colors.error} />
                                    <Text style={[styles.tileTitle, { color: activeFilter === 'LOST' ? '#FFFFFF' : colors.text }]}>
                                        Lost Items
                                    </Text>
                                    <Text style={[styles.tileSub, { color: activeFilter === 'LOST' ? 'rgba(255,255,255,0.88)' : colors.secondary }]}>
                                        Free · {complaints.length}
                                    </Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                    style={[
                                        styles.desktopTile,
                                        {
                                            backgroundColor: activeFilter === 'BOUNTY' ? colors.primary : colors.surface,
                                            borderColor: activeFilter === 'BOUNTY' ? colors.primary : colors.border,
                                        },
                                    ]}
                                    onPress={() => setActiveFilter('BOUNTY')}
                                >
                                    <Award size={19} color={activeFilter === 'BOUNTY' ? '#FFFFFF' : colors.bounty} />
                                    <Text style={[styles.tileTitle, { color: activeFilter === 'BOUNTY' ? '#FFFFFF' : colors.text }]}>
                                        Rewards
                                    </Text>
                                    <Text style={[styles.tileSub, { color: activeFilter === 'BOUNTY' ? 'rgba(255,255,255,0.88)' : colors.bounty }]}>
                                        {bountyCount} active
                                    </Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                    style={[
                                        styles.desktopTile,
                                        {
                                            backgroundColor: activeFilter === 'FOUND' ? colors.primary : colors.surface,
                                            borderColor: activeFilter === 'FOUND' ? colors.primary : colors.border,
                                        },
                                    ]}
                                    onPress={() => setActiveFilter('FOUND')}
                                >
                                    <HandHeart size={19} color={activeFilter === 'FOUND' ? '#FFFFFF' : colors.secondary} />
                                    <Text style={[styles.tileTitle, { color: activeFilter === 'FOUND' ? '#FFFFFF' : colors.text }]}>
                                        Found
                                    </Text>
                                    <Text style={[styles.tileSub, { color: activeFilter === 'FOUND' ? 'rgba(255,255,255,0.88)' : colors.textSecondary }]}>
                                        {reportedItems.length} to claim
                                    </Text>
                                </TouchableOpacity>
                            </View>

                            {/* Always-visible Category Filter Strip */}
                            <ScrollView
                                horizontal
                                showsHorizontalScrollIndicator={false}
                                contentContainerStyle={styles.categoryStripScroll}
                            >
                                {CATEGORIES.map((cat) => {
                                    const active = selectedCategory === cat;
                                    return (
                                        <TouchableOpacity
                                            key={cat}
                                            style={[
                                                styles.chip,
                                                {
                                                    borderColor: active ? colors.primary : colors.border,
                                                    backgroundColor: active ? colors.primary : colors.surface,
                                                },
                                            ]}
                                            onPress={() => {
                                                setSelectedCategory(cat);
                                                fetchFeed({ silent: true, category: cat });
                                            }}
                                        >
                                            <Text style={{ color: active ? '#FFFFFF' : colors.text, fontSize: 12, fontWeight: '600' }}>
                                                {cat}
                                            </Text>
                                        </TouchableOpacity>
                                    );
                                })}
                            </ScrollView>

                            {/* 2-Column Listings Grid */}
                            {loading ? (
                                <View style={styles.loadingWrap}>
                                    <ActivityIndicator size="large" color={colors.primary} />
                                </View>
                            ) : unifiedFeed.length === 0 ? (
                                <View style={[styles.emptyCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                    <Text style={[styles.emptyTitle, { color: colors.text }]}>No matching listings found</Text>
                                    <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                        File a lost complaint or report a found item so nearby neighbors can help.
                                    </Text>
                                    <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
                                        <TouchableOpacity
                                            style={[styles.emptyBtn, { backgroundColor: colors.primary }]}
                                            onPress={() => navigateOnce('/victim/search')}
                                        >
                                            <Plus size={16} color="#FFFFFF" />
                                            <Text style={styles.emptyBtnText}>Post Lost</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                            style={[styles.emptyBtn, { backgroundColor: colors.secondary }]}
                                            onPress={() => navigateOnce('/founder/report')}
                                        >
                                            <Plus size={16} color="#FFFFFF" />
                                            <Text style={styles.emptyBtnText}>Report Found</Text>
                                        </TouchableOpacity>
                                    </View>
                                </View>
                            ) : (
                                <View style={styles.desktopCardsGrid}>
                                    {unifiedFeed.map((item) => (
                                        <View key={item.key} style={styles.desktopCardCell}>
                                            {renderDesktopCard({ item })}
                                        </View>
                                    ))}
                                </View>
                            )}
                        </View>

                        {/* Right 5 Columns: Live Interactive Map + Floating Preview */}
                        <View style={styles.desktopRightCol}>
                            <View style={styles.mapShell}>
                                <LiveMapCanvas
                                    pins={mapPins}
                                    selectedId={selectedPin?.id || null}
                                    onSelectPin={(pin) => setSelectedPinId(pin.id)}
                                    onOpenPin={openPinDetail}
                                    userCoords={resolvedUserCoords}
                                    height={580}
                                    radiusLabel={`Live Map · ${mapPins.length} pins`}
                                    onRecenter={() => fetchFeed({ promptLocation: true })}
                                    showSequentialTooltip
                                />

                                {selectedPin && (
                                    <View style={[styles.mapPreviewCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                        {selectedPin.kind === 'FOUND' ? (
                                            <View style={[styles.mapPreviewThumb, { backgroundColor: colors.surfaceContainer, alignItems: 'center', justifyContent: 'center' }]}>
                                                <Lock size={18} color={colors.textSecondary} />
                                            </View>
                                        ) : selectedPin.imageUri ? (
                                            <Image source={{ uri: selectedPin.imageUri }} style={styles.mapPreviewThumb} resizeMode="cover" />
                                        ) : (
                                            <View style={[styles.mapPreviewThumb, { backgroundColor: colors.surfaceContainer, alignItems: 'center', justifyContent: 'center' }]}>
                                                <MapPin size={18} color={colors.primary} />
                                            </View>
                                        )}

                                        <View style={{ flex: 1, minWidth: 0 }}>
                                            <View style={[styles.miniPill, { backgroundColor: selectedPin.cashPrize ? colors.bountyContainer : colors.surfaceVariant }]}>
                                                <Text style={[styles.miniPillText, { color: selectedPin.cashPrize ? colors.bountyText : colors.primary }]}>
                                                    {selectedPin.cashPrize ? `${selectedPin.cashPrize} Reward` : selectedPin.kind === 'FOUND' ? 'Found Item' : 'Lost Alert'}
                                                </Text>
                                            </View>
                                            <Text style={[styles.mapPreviewTitle, { color: colors.text }]} numberOfLines={1}>
                                                {selectedPin.title}
                                            </Text>
                                            <Text style={[styles.mapPreviewSub, { color: colors.textSecondary }]} numberOfLines={1}>
                                                {selectedPin.location}
                                            </Text>
                                        </View>

                                        <TouchableOpacity
                                            style={[styles.mapPreviewOpenBtn, { backgroundColor: colors.primary }]}
                                            onPress={() =>
                                                selectedPin.kind === 'FOUND'
                                                    ? navigateOnce(`/victim/claim/${selectedPin.id}`)
                                                    : navigateOnce({ pathname: '/founder/complaint-detail', params: { id: selectedPin.id } })
                                            }
                                        >
                                            <Text style={styles.mapPreviewOpenText}>Open</Text>
                                        </TouchableOpacity>
                                    </View>
                                )}
                            </View>
                        </View>
                    </View>
                </ScrollView>
            </SafeAreaView>
        );
    }

    // Mobile Rapido-Style Home Feed Layout
    const mapVisibleBottomInset =
        sheetMode === 'FULL_MAP'
            ? dockClearance + 60
            : Math.max(0, stageHeight - splitTop);

    const MobilePinnedSearch = (
        <View style={styles.rapidoPinnedSearchWrap}>
            {/* Borderless Pill Search Input + Filter */}
            <View style={[styles.mobileSearchPill, { backgroundColor: colors.surface, borderColor: hasCustomFilter ? colors.primary : colors.border }]}>
                <Search size={19} color={colors.primary} />
                <AppTextInput
                    style={[styles.mobileSearchInput, { color: colors.text }]}
                    placeholder="Search item or location..."
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    numberOfLines={1}
                    returnKeyType="search"
                    onSubmitEditing={() => fetchFeed()}
                />
                {!!searchQuery && (
                    <TouchableOpacity onPress={() => setSearchQuery('')}>
                        <X size={17} color={colors.textSecondary} />
                    </TouchableOpacity>
                )}
                <TouchableOpacity
                    onPress={() => {
                        setHeaderFilterVisible(false);
                        setShowFilters((v) => !v);
                    }}
                    style={[styles.filterPillIcon, { backgroundColor: showFilters || hasCustomFilter ? colors.surfaceVariant : colors.surfaceLow }]}
                >
                    <SlidersHorizontal size={17} color={showFilters || hasCustomFilter ? colors.primary : colors.textSecondary} />
                    {hasCustomFilter && <View style={[styles.filterDot, { backgroundColor: colors.primary }]} />}
                </TouchableOpacity>
            </View>

            {FilterDrawer}

            {locationHint && filterType === 'RADIUS' && (
                <View style={[styles.locationBanner, { backgroundColor: colors.bountyContainer, borderColor: colors.bounty + '40' }]}>
                    <Navigation size={15} color={colors.bounty} />
                    <Text style={[styles.locationBannerText, { color: colors.text }]}>{locationHint}</Text>
                    <TouchableOpacity
                        style={[styles.turnOnBtn, { backgroundColor: colors.primary }]}
                        onPress={() => requestTurnOnLocation(locationIssue || 'services_disabled')}
                    >
                        <Text style={styles.turnOnBtnText}>Turn On</Text>
                    </TouchableOpacity>
                </View>
            )}
        </View>
    );

    const MobileSheetHeader = (
        <View style={styles.rapidoSheetInner}>
            {/* 3 Quick Category Tiles: Lost, Found, Rewards */}
            <View style={styles.bentoRow}>
                <TouchableOpacity
                    activeOpacity={0.88}
                    onPress={() => setActiveFilter(activeFilter === 'LOST' ? 'ALL' : 'LOST')}
                    style={[
                        styles.bentoTile,
                        {
                            backgroundColor: colors.surface,
                            borderColor: activeFilter === 'LOST' ? colors.primary : colors.border,
                            borderWidth: activeFilter === 'LOST' ? 2 : 1,
                        },
                    ]}
                >
                    <View style={[styles.bentoIconCircle, { backgroundColor: colors.errorContainer }]}>
                        <AlertCircle size={16} color={colors.errorText} />
                    </View>
                    <Text style={[styles.bentoTitle, { color: colors.text }]}>Lost</Text>
                    <Text style={[styles.bentoSub, { color: colors.secondary }]}>{complaints.length} active</Text>
                </TouchableOpacity>

                <TouchableOpacity
                    activeOpacity={0.88}
                    onPress={() => setActiveFilter(activeFilter === 'FOUND' ? 'ALL' : 'FOUND')}
                    style={[
                        styles.bentoTile,
                        {
                            backgroundColor: colors.surface,
                            borderColor: activeFilter === 'FOUND' ? colors.primary : colors.border,
                            borderWidth: activeFilter === 'FOUND' ? 2 : 1,
                        },
                    ]}
                >
                    <View style={[styles.bentoIconCircle, { backgroundColor: colors.secondaryContainer }]}>
                        <PackageCheck size={16} color={colors.secondaryText} />
                    </View>
                    <Text style={[styles.bentoTitle, { color: colors.text }]}>Found</Text>
                    <Text style={[styles.bentoSub, { color: colors.secondary }]}>{reportedItems.length} items</Text>
                </TouchableOpacity>

                <TouchableOpacity
                    activeOpacity={0.88}
                    onPress={() => setActiveFilter(activeFilter === 'BOUNTY' ? 'ALL' : 'BOUNTY')}
                    style={[
                        styles.bentoTile,
                        {
                            backgroundColor: colors.surface,
                            borderColor: activeFilter === 'BOUNTY' ? colors.primary : colors.border,
                            borderWidth: activeFilter === 'BOUNTY' ? 2 : 1,
                        },
                    ]}
                >
                    <View style={[styles.bentoIconCircle, { backgroundColor: colors.bountyContainer }]}>
                        <Award size={16} color={colors.bountyText} />
                    </View>
                    <Text style={[styles.bentoTitle, { color: colors.text }]}>Rewards</Text>
                    <Text style={[styles.bentoSub, styles.monoText, { color: colors.bounty }]}>{bountyCount} active</Text>
                </TouchableOpacity>
            </View>

            {/* Section Header (duplicate status/category chips moved strictly into Filters) */}
            <View style={styles.sectionHeaderWrap}>
                <View style={styles.sectionHeaderRow}>
                    <Text style={[styles.sectionHeaderTitle, { color: colors.text }]} numberOfLines={1}>
                        Nearby Reports
                    </Text>
                    <TouchableOpacity
                        style={[styles.smallPill, { backgroundColor: colors.surface, flexDirection: 'row', alignItems: 'center', gap: 4 }]}
                        onPress={() => navigateOnce('/map')}
                    >
                        <MapIcon size={13} color={colors.primary} />
                        <Text style={[styles.smallPillText, { color: colors.primary }]}>Full Map</Text>
                    </TouchableOpacity>
                </View>
            </View>

            {selectedPinId && selectedPin && (
                <TouchableOpacity
                    activeOpacity={0.9}
                    onPress={() => openPinDetail(selectedPin)}
                    style={[styles.mobileMapPreviewBar, { backgroundColor: colors.surface, borderColor: colors.primary + '44', borderWidth: 1, borderRadius: 16 }]}
                >
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={[styles.mobileMapPreviewTitle, { color: colors.text }]} numberOfLines={1}>
                            {selectedPin.title}
                        </Text>
                        <Text style={[styles.mobileMapPreviewSub, { color: colors.textSecondary }]} numberOfLines={1}>
                            {selectedPin.cashPrize ? `${selectedPin.cashPrize} · ` : selectedPin.kind === 'FOUND' ? 'Found Item · ' : 'Lost Alert · '}
                            {selectedPin.location}
                        </Text>
                    </View>
                    <View style={[styles.mobileMapOpenBtn, { backgroundColor: colors.primary }]}>
                        <Text style={styles.mobileMapOpenText}>View More</Text>
                    </View>
                </TouchableOpacity>
            )}
        </View>
    );

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['top']}>
            {/* Clean Airy Top Bar (Stitch Mobile) */}
            <View
                style={[styles.airyHeader, { backgroundColor: colors.background }]}
                onLayout={(e) => {
                    const bottomY = insets.top + e.nativeEvent.layout.height;
                    if (Math.abs(bottomY - headerBottomY) > 2) {
                        setHeaderBottomY(bottomY);
                    }
                }}
            >
                <View style={styles.airyBrandRow}>
                    <View style={[styles.airyBrandCircle, { backgroundColor: colors.primary }]}>
                        <Compass size={21} color="#FFFFFF" />
                    </View>
                    <View style={{ minWidth: 0, flexShrink: 1 }}>
                        <Text style={[styles.airyTitle, { color: colors.text }]}>FindMyThing</Text>
                        <TouchableOpacity
                            onPress={() => {
                                setShowFilters(false);
                                setHeaderFilterVisible((v) => !v);
                            }}
                            style={styles.airyLocRow}
                            activeOpacity={0.75}
                        >
                            <MapPin size={12.5} color={colors.primary} />
                            <Text style={[styles.airyLocText, { color: headerFilterVisible || hasCustomFilter ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
                                {activeFilterSummary()}
                            </Text>
                            <View style={styles.airyFilterIconWrap}>
                                <SlidersHorizontal
                                    size={12}
                                    color={headerFilterVisible || hasCustomFilter ? colors.primary : colors.textSecondary}
                                />
                                {hasCustomFilter && <View style={[styles.airyFilterDot, { backgroundColor: colors.primary }]} />}
                            </View>
                        </TouchableOpacity>
                    </View>
                </View>
            </View>

            <View
                style={styles.mobileStage}
                onLayout={(e) => {
                    const nextH = e.nativeEvent.layout.height;
                    if (nextH > 200 && Math.abs(nextH - stageHeight) > 4) {
                        setStageHeight(nextH);
                    }
                }}
            >
                {/* Full-Screen Background Interactive Map */}
                <LiveMapCanvas
                    pins={mapPins}
                    selectedId={selectedPin?.id || null}
                    onSelectPin={(pin) => setSelectedPinId(pin.id)}
                    onOpenPin={openPinDetail}
                    userCoords={resolvedUserCoords}
                    height={stageHeight}
                    borderRadius={0}
                    bottomInset={mapVisibleBottomInset}
                    radiusLabel={
                        filterType === 'RADIUS' && filterRadius !== 'All'
                            ? `${filterRadius} km • ${mapPins.length} pins`
                            : `All Locations • 1 km view • ${mapPins.length} pins`
                    }
                    circleRadiusMeters={
                        filterType === 'RADIUS' && filterRadius !== 'All'
                            ? Number(filterRadius) * 1000
                            : 1000
                    }
                    onRecenter={() => fetchFeed({ promptLocation: true })}
                    onMapPress={() => {
                        if (sheetModeRef.current !== 'FULL_MAP') {
                            snapSheetTo('FULL_MAP');
                        }
                    }}
                    showSequentialTooltip
                />

                {/* Draggable Bottom Sheet (native transform translateY = 60/120fps, zero layout jerk) */}
                <Animated.View
                    style={[
                        styles.rapidoSheetOverlay,
                        {
                            height: stageHeight - expandedTop,
                            transform: [{ translateY: sheetTopAnim }],
                            backgroundColor: colors.background,
                            borderTopColor: colors.border,
                        },
                    ]}
                >
                    {/* Draggable Handle Bar right above the Search Bar */}
                    <View
                        {...sheetPanResponder.panHandlers}
                        style={[
                            styles.rapidoDragBar,
                            Platform.OS === 'web'
                                ? ({ touchAction: 'none', cursor: 'grab', userSelect: 'none' } as any)
                                : undefined,
                        ]}
                    >
                        <View style={[styles.rapidoHandle, { backgroundColor: colors.border }]} />
                        <View style={styles.rapidoDragHintRow}>
                            {sheetMode === 'FULL_MAP' ? (
                                <ChevronUp size={14} color={colors.primary} />
                            ) : (
                                <ChevronDown size={14} color={colors.textSecondary} />
                            )}
                            <Text style={[styles.rapidoDragHintText, { color: sheetMode === 'FULL_MAP' ? colors.primary : colors.textSecondary }]}>
                                {sheetMode === 'FULL_MAP'
                                    ? `Pull up for nearby items (${unifiedFeed.length})`
                                    : sheetMode === 'EXPANDED'
                                        ? 'Pull down to view map'
                                        : 'Drag down bar for full map'}
                            </Text>
                        </View>
                    </View>

                    {/* Pinned Search Bar (stays fixed at top while list scrolls) */}
                    {MobilePinnedSearch}

                    <View style={{ flex: 1 }} {...listSheetPanResponder.panHandlers}>
                        <FlatList
                            data={loading ? [] : unifiedFeed}
                            keyExtractor={(item) => item.key}
                            renderItem={renderMobileCard}
                            ListHeaderComponent={MobileSheetHeader}
                            contentContainerStyle={styles.mobileListContent}
                            keyboardShouldPersistTaps="handled"
                            showsVerticalScrollIndicator={false}
                            scrollEnabled={sheetMode === 'EXPANDED'}
                            bounces={false}
                            overScrollMode="never"
                            initialNumToRender={6}
                            maxToRenderPerBatch={6}
                            windowSize={5}
                            updateCellsBatchingPeriod={50}
                            removeClippedSubviews={Platform.OS === 'android'}
                            scrollEventThrottle={16}
                            onScroll={(e) => {
                                listScrollYRef.current = e.nativeEvent.contentOffset.y;
                            }}
                            refreshControl={
                            <RefreshControl
                                refreshing={refreshing}
                                onRefresh={() => {
                                    setRefreshing(true);
                                    fetchFeed({ silent: true });
                                }}
                                tintColor={colors.primary}
                            />
                        }
                        ListEmptyComponent={
                            loading ? (
                                <View style={styles.loadingWrap}>
                                    <ActivityIndicator size="large" color={colors.primary} />
                                </View>
                            ) : (
                                <View style={[styles.emptyCard, { backgroundColor: colors.surface, borderColor: colors.border, marginHorizontal: 16 }]}>
                                    <Text style={[styles.emptyTitle, { color: colors.text }]}>No matching listings yet</Text>
                                    <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                        Tap Post below to file a lost complaint or report an item you found.
                                    </Text>
                                </View>
                            )
                        }
                    />
                    </View>
                </Animated.View>
            </View>

            <FloatingDock
                activeTab="home"
                onPostPress={() => navigateOnce('/victim/search')}
                unreadNotifications={unreadNotifications}
            />

            {/* Separate Header Filter Popup anchored directly below the FindMyThing header */}
            <Modal
                visible={headerFilterVisible}
                transparent
                animationType="fade"
                onRequestClose={() => setHeaderFilterVisible(false)}
            >
                <Pressable
                    style={[styles.headerFilterBackdrop, { paddingTop: Math.max(58, headerBottomY + 2) }]}
                    onPress={() => setHeaderFilterVisible(false)}
                >
                    <Pressable style={styles.headerFilterCardWrap} onPress={() => {}}>
                        <ScrollView bounces={false} showsVerticalScrollIndicator={false} style={{ maxHeight: height * 0.68 }}>
                            {renderFilterControls(() => setHeaderFilterVisible(false), true)}
                        </ScrollView>
                    </Pressable>
                </Pressable>
            </Modal>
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
        gap: 10,
    },
    airyBrandRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        flex: 1,
        minWidth: 0,
    },
    airyBrandCircle: {
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#2563EB',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.18,
        shadowRadius: 8,
        elevation: 3,
    },
    airyTitle: {
        fontSize: 20,
        fontWeight: '700',
        letterSpacing: -0.3,
    },
    regionTag: {
        borderRadius: 9999,
        paddingHorizontal: 8,
        paddingVertical: 2,
    },
    regionTagText: {
        fontSize: 10,
        fontWeight: '600',
    },
    airyLocRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        marginTop: 2,
        alignSelf: 'flex-start',
        maxWidth: '100%',
    },
    airyLocText: {
        fontSize: 11.5,
        fontWeight: '500',
        flexShrink: 1,
    },
    airyFilterIconWrap: {
        position: 'relative',
        marginLeft: 2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    airyFilterDot: {
        position: 'absolute',
        top: -2,
        right: -3,
        width: 6,
        height: 6,
        borderRadius: 3,
    },
    headerFilterBackdrop: {
        flex: 1,
        backgroundColor: 'rgba(15, 23, 42, 0.24)',
        paddingHorizontal: 14,
    },
    headerFilterCardWrap: {
        borderRadius: 20,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.16,
        shadowRadius: 24,
        elevation: 12,
    },
    filterPopupHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 10,
    },
    filterPopupTitle: {
        fontSize: 14,
        fontWeight: '700',
    },
    mobileStage: {
        flex: 1,
        position: 'relative',
        overflow: 'hidden',
    },
    rapidoSheetOverlay: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        borderTopLeftRadius: 26,
        borderTopRightRadius: 26,
        borderTopWidth: 1,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: -4 },
        shadowOpacity: 0.1,
        shadowRadius: 18,
        elevation: 10,
        overflow: 'hidden',
        zIndex: 30,
    },
    rapidoDragBar: {
        paddingTop: 10,
        paddingBottom: 8,
        paddingHorizontal: 16,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
    },
    rapidoDragHintRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    rapidoDragHintText: {
        fontSize: 10.5,
        fontWeight: '600',
    },
    rapidoPinnedSearchWrap: {
        paddingHorizontal: 16,
        paddingTop: 2,
        paddingBottom: 8,
        gap: 8,
    },
    rapidoSheetInner: {
        paddingHorizontal: 16,
        paddingTop: 4,
        gap: 10,
        marginBottom: 4,
    },
    mobileListContent: {
        paddingHorizontal: 0,
        paddingTop: 0,
        paddingBottom: 110,
        gap: 12,
    },
    rapidoHandle: {
        width: 44,
        height: 5,
        borderRadius: 999,
        alignSelf: 'center',
    },
    sectionHeaderWrap: {
        gap: 10,
    },
    categoryStripScroll: {
        gap: 8,
        paddingRight: 8,
    },
    mobileMapCard: {
        borderRadius: 22,
        borderWidth: 1,
        overflow: 'hidden',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.07,
        shadowRadius: 18,
        elevation: 3,
    },
    mobileMapPreviewBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderTopWidth: 1,
    },
    mobileMapPreviewTitle: {
        fontSize: 14,
        fontWeight: '700',
    },
    mobileMapPreviewSub: {
        fontSize: 12,
        marginTop: 1,
    },
    mobileMapOpenBtn: {
        borderRadius: 9999,
        paddingHorizontal: 13,
        paddingVertical: 7,
    },
    mobileMapOpenText: {
        color: '#FFFFFF',
        fontSize: 12,
        fontWeight: '700',
    },
    mobileMapExpandBtn: {
        width: 32,
        height: 32,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
    },
    mobileSearchPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        borderRadius: 9999,
        borderWidth: 1,
        paddingLeft: 13,
        paddingRight: 7,
        height: 42,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    mobileSearchInput: {
        flex: 1,
        fontSize: 13,
        height: '100%',
        paddingVertical: 0,
        textAlignVertical: 'center',
    },
    filterPillIcon: {
        width: 34,
        height: 34,
        borderRadius: 17,
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
    },
    filterDot: {
        position: 'absolute',
        top: 5,
        right: 5,
        width: 7,
        height: 7,
        borderRadius: 4,
    },
    bentoRow: {
        flexDirection: 'row',
        gap: 10,
    },
    bentoTile: {
        flex: 1,
        borderRadius: 16,
        padding: 10,
        gap: 3,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.05,
        shadowRadius: 14,
        elevation: 2,
    },
    bentoIconCircle: {
        width: 30,
        height: 30,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 1,
    },
    bentoTitle: {
        fontSize: 12.5,
        fontWeight: '700',
    },
    bentoSub: {
        fontSize: 11,
        fontWeight: '600',
    },
    foundBanner: {
        borderRadius: 16,
        padding: 10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    foundBannerIcon: {
        width: 34,
        height: 34,
        borderRadius: 17,
        alignItems: 'center',
        justifyContent: 'center',
    },
    foundBannerTitle: {
        fontSize: 12.5,
        fontWeight: '700',
    },
    foundBannerSub: {
        fontSize: 11,
    },
    foundBannerCta: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        borderRadius: 9999,
        paddingHorizontal: 10,
        paddingVertical: 6,
    },
    foundBannerCtaText: {
        color: '#FFFFFF',
        fontSize: 11,
        fontWeight: '700',
    },
    sectionHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    sectionHeaderTitle: {
        fontSize: 19,
        fontWeight: '700',
        letterSpacing: -0.2,
    },
    filterPillsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    smallPill: {
        borderRadius: 9999,
        paddingHorizontal: 10,
        paddingVertical: 5,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 6,
        elevation: 1,
    },
    smallPillText: {
        fontSize: 11,
        fontWeight: '600',
    },
    mobileCard: {
        borderRadius: 16,
        padding: 12,
        marginHorizontal: 16,
        borderWidth: 1,
        gap: 9,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    mobileCardTop: {
        flexDirection: 'row',
        gap: 10,
        alignItems: 'flex-start',
    },
    thumbBox: {
        width: 72,
        height: 72,
        borderRadius: 12,
    },
    hiddenPhotoBox: {
        alignItems: 'center',
        justifyContent: 'center',
        gap: 3,
    },
    hiddenPhotoText: {
        fontSize: 10,
        fontWeight: '600',
    },
    mobileCardBody: {
        flex: 1,
        minWidth: 0,
        gap: 3,
    },
    cardMetaTop: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 6,
        flexWrap: 'wrap',
    },
    badgePill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        borderRadius: 9999,
        paddingHorizontal: 7,
        paddingVertical: 2.5,
    },
    badgeText: {
        fontSize: 10.5,
        fontWeight: '600',
    },
    monoText: {
        fontFamily: Platform.OS === 'web' ? '"IBM Plex Mono", monospace' : 'monospace',
        fontWeight: '600',
    },
    timeText: {
        fontSize: 11,
    },
    cardTitle: {
        fontSize: 14,
        fontWeight: '700',
    },
    locationRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    locationMeta: {
        fontSize: 12,
        flex: 1,
    },
    mobileCardFooter: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    footerTrustRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        flex: 1,
        minWidth: 0,
    },
    footerTrustText: {
        fontSize: 11,
        fontWeight: '500',
    },
    cardActionPill: {
        borderRadius: 9999,
        paddingHorizontal: 11,
        paddingVertical: 5,
    },
    cardActionText: {
        fontSize: 11.5,
        fontWeight: '700',
    },
    desktopScrollContent: {
        paddingBottom: 40,
    },
    desktopGrid: {
        width: '100%',
        maxWidth: 1280,
        alignSelf: 'center',
        paddingHorizontal: 24,
        paddingTop: 24,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 24,
    },
    desktopLeftCol: {
        flex: 7,
        minWidth: 0,
        gap: 18,
    },
    desktopRightCol: {
        flex: 5,
        ...(Platform.OS === 'web' ? ({ position: 'sticky', top: 88 } as any) : {}),
    },
    desktopHeroRow: {
        flexDirection: 'row',
        alignItems: 'flex-end',
        justifyContent: 'space-between',
        gap: 12,
    },
    desktopTitle: {
        fontSize: 24,
        fontWeight: '700',
        letterSpacing: -0.3,
    },
    desktopSubtitle: {
        fontSize: 14,
        marginTop: 2,
    },
    activeBadge: {
        borderRadius: 9999,
        paddingHorizontal: 12,
        paddingVertical: 5,
    },
    activeBadgeText: {
        fontSize: 12,
        fontWeight: '700',
    },
    desktopTileRow: {
        flexDirection: 'row',
        gap: 12,
    },
    desktopTile: {
        flex: 1,
        borderRadius: 20,
        padding: 14,
        borderWidth: 1,
        gap: 4,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
    },
    tileTitle: {
        fontSize: 14,
        fontWeight: '700',
        marginTop: 4,
    },
    tileSub: {
        fontSize: 12,
        fontWeight: '600',
    },
    desktopCardsGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 16,
    },
    desktopCardCell: {
        width: '48.6%',
    },
    desktopCard: {
        borderRadius: 20,
        borderWidth: 1,
        overflow: 'hidden',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.06,
        shadowRadius: 20,
        height: '100%',
    },
    desktopCardImageWrap: {
        height: 168,
        position: 'relative',
    },
    desktopCardImage: {
        width: '100%',
        height: '100%',
    },
    desktopHiddenBanner: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    floatingBadgeWrap: {
        position: 'absolute',
        top: 12,
        left: 12,
    },
    desktopCardBody: {
        padding: 16,
        gap: 6,
        flex: 1,
    },
    desktopDesc: {
        fontSize: 13,
        lineHeight: 18,
    },
    desktopCardFooter: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: 'auto',
        paddingTop: 10,
    },
    monoCase: {
        fontSize: 12,
        fontWeight: '600',
    },
    desktopOpenPill: {
        borderRadius: 9999,
        paddingHorizontal: 12,
        paddingVertical: 6,
    },
    desktopOpenText: {
        fontSize: 12,
        fontWeight: '700',
    },
    mapShell: {
        position: 'relative',
        borderRadius: 24,
        overflow: 'hidden',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.1,
        shadowRadius: 28,
    },
    mapPreviewCard: {
        position: 'absolute',
        bottom: 14,
        left: 14,
        right: 14,
        borderRadius: 20,
        borderWidth: 1,
        padding: 12,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.16,
        shadowRadius: 24,
    },
    mapPreviewThumb: {
        width: 58,
        height: 58,
        borderRadius: 12,
    },
    miniPill: {
        alignSelf: 'flex-start',
        borderRadius: 9999,
        paddingHorizontal: 8,
        paddingVertical: 2,
    },
    miniPillText: {
        fontSize: 11,
        fontWeight: '700',
    },
    mapPreviewTitle: {
        fontSize: 15,
        fontWeight: '700',
        marginTop: 2,
    },
    mapPreviewSub: {
        fontSize: 12.5,
    },
    mapPreviewOpenBtn: {
        borderRadius: 9999,
        paddingHorizontal: 14,
        paddingVertical: 8,
    },
    mapPreviewOpenText: {
        color: '#FFFFFF',
        fontSize: 12.5,
        fontWeight: '700',
    },
    filterPanel: {
        borderRadius: 20,
        borderWidth: 1,
        padding: 14,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.06,
        shadowRadius: 16,
        elevation: 2,
    },
    filterLabel: {
        fontSize: 12,
        fontWeight: '700',
        marginBottom: 6,
    },
    chipScroll: {
        gap: 8,
        paddingRight: 8,
    },
    chip: {
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 9999,
        borderWidth: 1,
    },
    scopeRow: {
        flexDirection: 'row',
        gap: 8,
    },
    scopeBtn: {
        flex: 1,
        paddingVertical: 8,
        borderRadius: 12,
        borderWidth: 1,
        alignItems: 'center',
    },
    selectRow: {
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 12,
        borderWidth: 1,
    },
    filterActionsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        marginTop: 14,
    },
    resetBtn: {
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderRadius: 9999,
        borderWidth: 1,
    },
    applyBtn: {
        paddingVertical: 11,
        borderRadius: 9999,
        alignItems: 'center',
    },
    locationBanner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 16,
        borderWidth: 1,
    },
    locationBannerText: {
        flex: 1,
        fontSize: 12.5,
    },
    turnOnBtn: {
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 9999,
    },
    turnOnBtnText: {
        color: '#FFFFFF',
        fontSize: 11.5,
        fontWeight: '700',
    },
    loadingWrap: {
        flex: 1,
        minHeight: 260,
        alignItems: 'center',
        justifyContent: 'center',
    },
    emptyCard: {
        borderRadius: 20,
        borderWidth: 1,
        padding: 28,
        alignItems: 'center',
        gap: 8,
    },
    emptyTitle: {
        fontSize: 17,
        fontWeight: '700',
        textAlign: 'center',
    },
    emptyDesc: {
        fontSize: 13.5,
        textAlign: 'center',
        lineHeight: 20,
    },
    emptyBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        borderRadius: 9999,
        paddingHorizontal: 16,
        paddingVertical: 10,
    },
    emptyBtnText: {
        color: '#FFFFFF',
        fontSize: 13,
        fontWeight: '700',
    },
});
