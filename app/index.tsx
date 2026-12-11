import { useFocusEffect, useRouter } from 'expo-router';
import * as Location from 'expo-location';
import {
    Calendar,
    ChevronRight,
    MapPin,
    Navigation,
    Plus,
    Search,
    SlidersHorizontal,
    X,
} from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
    ActivityIndicator,
    FlatList,
    Image,
    KeyboardAvoidingView,
    Linking,
    Platform,
    RefreshControl,
    ScrollView,
    StyleSheet,
    Text,
    TouchableOpacity,
    useWindowDimensions,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppTextInput from '../components/AppTextInput';
import Card from '../components/Card';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { Complaint, Item, searchComplaints, searchReportedItems } from '../store';
import { showAlert } from '../utils/alert';
import { wakeUpServer } from '../utils/serverWakeUp';

type HomeSection = 'LOST' | 'FOUND';
type FilterScope = 'RADIUS' | 'COMMUNITY' | 'ORGANIZATION';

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
    'Other',
];

const RADIUS_OPTIONS = ['All', '1', '2', '5', '10', '100', '250', '500'];

export default function LandingScreen() {
    const router = useRouter();
    const { colors } = useTheme();
    const { token } = useAuth();
    const { width } = useWindowDimensions();
    const numColumns = width >= 640 ? 2 : 1;

    const [activeSection, setActiveSection] = useState<HomeSection>('LOST');
    const [reportedItems, setReportedItems] = useState<Item[]>([]);
    const [complaints, setComplaints] = useState<Complaint[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);

    // Independent search queries per section
    const [lostQuery, setLostQuery] = useState('');
    const [foundQuery, setFoundQuery] = useState('');

    // Shared filter panel state
    const [showFilters, setShowFilters] = useState(false);
    const [filterType, setFilterType] = useState<FilterScope>('RADIUS');
    const [filterRadius, setFilterRadius] = useState('All');
    const [selectedCategory, setSelectedCategory] = useState('All');
    const [selectedCommunity, setSelectedCommunity] = useState<any | null>(null);
    const [selectedOrg, setSelectedOrg] = useState<any | null>(null);
    const [comms, setComms] = useState<any[]>([]);
    const [orgs, setOrgs] = useState<any[]>([]);

    const [locationHint, setLocationHint] = useState<string | null>(null);
    const [locationIssue, setLocationIssue] = useState<'services_disabled' | 'permission_denied' | 'unavailable' | null>(null);

    const navLockRef = useRef(false);
    const cachedCoordsRef = useRef<{ lat?: number; lng?: number; fetchedAt: number }>({ fetchedAt: 0 });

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
                    }
                    return res;
                }
                return { issue: 'unavailable' };
            }

            const servicesEnabled = await Location.hasServicesEnabledAsync();
            if (!servicesEnabled) {
                return { issue: 'services_disabled' };
            }

            const perm = forcePrompt
                ? await Location.requestForegroundPermissionsAsync()
                : await Location.getForegroundPermissionsAsync();
            if (perm.status !== 'granted') {
                return { issue: 'permission_denied' };
            }

            let loc = null;
            try {
                loc = await Location.getLastKnownPositionAsync({});
                if (!loc) {
                    loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
                }
            } catch {}
            if (loc) {
                cachedCoordsRef.current = { lat: loc.coords.latitude, lng: loc.coords.longitude, fetchedAt: Date.now() };
                return { lat: loc.coords.latitude, lng: loc.coords.longitude };
            }
            return { issue: 'unavailable' };
        } catch {
            return { issue: 'unavailable' };
        }
    }, []);

    const fetchFeed = useCallback(async (overrides?: {
        section?: HomeSection;
        lostQ?: string;
        foundQ?: string;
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
        const qLost = overrides?.lostQ !== undefined ? overrides.lostQ : lostQuery;
        const qFound = overrides?.foundQ !== undefined ? overrides.foundQ : foundQuery;

        if (!overrides?.silent) setLoading(true);
        setLocationHint(null);
        setLocationIssue(null);

        try {
            let lat: number | undefined;
            let lng: number | undefined;
            let radiusNum: number | undefined;

            if (activeType === 'RADIUS') {
                if (activeRadius !== 'All') {
                    radiusNum = parseFloat(activeRadius);
                }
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
                                ? 'Location access is off or blocked. Please enable location in your browser settings to filter nearby items.'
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
                searchReportedItems(qLost, commId, orgId, lat, lng, radiusNum, catParam),
                searchComplaints(qFound, commId, orgId, lat, lng, radiusNum, catParam),
            ]);

            setReportedItems(itemsData);
            setComplaints(complaintsData);
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [filterType, filterRadius, selectedCategory, selectedCommunity, selectedOrg, lostQuery, foundQuery, getDeviceCoords]);

    const requestTurnOnLocation = async (issueType?: 'services_disabled' | 'permission_denied' | 'unavailable') => {
        if (Platform.OS === 'android') {
            if (issueType === 'services_disabled') {
                try {
                    await Location.enableNetworkProviderAsync();
                } catch {}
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

    const navigateOnce = (target: any) => {
        if (navLockRef.current) return;
        navLockRef.current = true;
        router.push(target);
        setTimeout(() => { navLockRef.current = false; }, 800);
    };

    const currentQuery = activeSection === 'LOST' ? lostQuery : foundQuery;
    const setCurrentQuery = (val: string) => {
        if (activeSection === 'LOST') setLostQuery(val);
        else setFoundQuery(val);
    };

    const activeFilterSummary = () => {
        const scopeLabel =
            filterType === 'COMMUNITY' && selectedCommunity
                ? `👥 ${selectedCommunity.name}`
                : filterType === 'ORGANIZATION' && selectedOrg
                    ? `🏢 ${selectedOrg.name}`
                    : filterRadius === 'All'
                        ? '📍 All locations'
                        : `📍 ${filterRadius} km`;
        return selectedCategory !== 'All' ? `${scopeLabel} • ${selectedCategory}` : scopeLabel;
    };

    const hasCustomFilter =
        filterType !== 'RADIUS' || filterRadius !== 'All' || selectedCategory !== 'All';

    const parseImageList = (raw: any, fallbackUri?: string): string[] => {
        let images: string[] = [];
        try {
            if (Array.isArray(raw)) {
                images = raw;
            } else if (typeof raw === 'string' && raw.trim()) {
                if (raw.trim().startsWith('[')) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) images = parsed;
                } else {
                    images = [raw];
                }
            }
        } catch {}
        if (images.length === 0 && fallbackUri) images = [fallbackUri];
        return images;
    };

    const renderReportedItemCard = ({ item }: { item: Item }) => {
        const images = parseImageList(item.imageUris, item.imageUri);
        return (
            <TouchableOpacity
                onPress={() => navigateOnce(`/victim/claim/${item.id}`)}
                activeOpacity={0.9}
                style={[styles.cardWrapper, numColumns > 1 && { maxWidth: '48.8%' }]}
            >
                <Card style={styles.card}>
                    {images.length > 0 ? (
                        <View style={[styles.itemImage, styles.noImagePlaceholder, { backgroundColor: colors.background, borderColor: colors.border }]}>
                            <Text style={{ fontSize: 22, marginBottom: 4 }}>🔒</Text>
                            <Text style={[styles.noImageText, { color: colors.textSecondary, textAlign: 'center' }]}>
                                Photo hidden until verified
                            </Text>
                        </View>
                    ) : (
                        <View style={[styles.itemImage, styles.noImagePlaceholder, { backgroundColor: colors.background, borderColor: colors.border }]}>
                            <Text style={[styles.noImageText, { color: colors.textSecondary }]}>No Image</Text>
                        </View>
                    )}

                    <View style={styles.itemHeader}>
                        <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={1}>{item.name}</Text>
                        <View style={[styles.badge, { backgroundColor: '#3B82F620' }]}>
                            <Text style={[styles.badgeText, { color: '#3B82F6' }]}>Found</Text>
                        </View>
                    </View>

                    {!!item.category && (
                        <Text style={[styles.categoryChip, { color: colors.textSecondary }]} numberOfLines={1}>
                            {item.category}
                        </Text>
                    )}

                    <View style={styles.metaRow}>
                        <MapPin size={15} color={colors.textSecondary} />
                        <Text style={[styles.itemMeta, { color: colors.textSecondary, flex: 1 }]} numberOfLines={1}>
                            {item.location}
                        </Text>
                        {typeof item.distanceKm === 'number' && (
                            <View style={[styles.distanceBadge, { backgroundColor: '#3B82F618' }]}>
                                <Text style={[styles.distanceBadgeText, { color: '#3B82F6' }]}>
                                    {item.distanceKm < 1 ? `${Math.round(item.distanceKm * 1000)} m` : `${item.distanceKm.toFixed(1)} km`}
                                </Text>
                            </View>
                        )}
                    </View>

                    <View style={styles.metaRow}>
                        <Calendar size={15} color={colors.textSecondary} />
                        <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>{item.date}</Text>
                    </View>

                    <Text style={[styles.description, { color: colors.textSecondary }]} numberOfLines={2}>
                        {item.description}
                    </Text>

                    <View style={[styles.footer, { borderTopColor: colors.border }]}>
                        <Text style={{ color: '#3B82F6', fontSize: 13, fontWeight: '700' }}>Tap to Claim</Text>
                        <ChevronRight size={18} color="#3B82F6" />
                    </View>
                </Card>
            </TouchableOpacity>
        );
    };

    const renderComplaintCard = ({ item }: { item: Complaint }) => {
        const images = parseImageList(item.imageUris);
        return (
            <TouchableOpacity
                onPress={() => navigateOnce({ pathname: '/founder/complaint-detail', params: { id: item.id } })}
                activeOpacity={0.9}
                style={[styles.cardWrapper, numColumns > 1 && { maxWidth: '48.8%' }]}
            >
                <Card style={styles.card}>
                    {images.length > 0 ? (
                        <Image
                            source={{ uri: images[0] }}
                            style={[styles.itemImage, { backgroundColor: colors.background }]}
                            resizeMode="contain"
                        />
                    ) : (
                        <View style={[styles.itemImage, styles.noImagePlaceholder, { backgroundColor: colors.background, borderColor: colors.border }]}>
                            <Text style={[styles.noImageText, { color: colors.textSecondary }]}>No Image</Text>
                        </View>
                    )}

                    <View style={styles.itemHeader}>
                        <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={1}>{item.name}</Text>
                        <View style={[styles.badge, { backgroundColor: item.status === 'NOTIFIED' ? colors.primary + '20' : '#EF444420' }]}>
                            <Text style={[styles.badgeText, { color: item.status === 'NOTIFIED' ? colors.primary : '#EF4444' }]}>
                                {item.status === 'NOTIFIED' ? 'Notified' : 'Lost'}
                            </Text>
                        </View>
                    </View>

                    {!!item.category && (
                        <Text style={[styles.categoryChip, { color: colors.textSecondary }]} numberOfLines={1}>
                            {item.category}
                        </Text>
                    )}

                    <View style={styles.metaRow}>
                        <MapPin size={15} color={colors.textSecondary} />
                        <Text style={[styles.itemMeta, { color: colors.textSecondary, flex: 1 }]} numberOfLines={1}>
                            {item.location}
                        </Text>
                        {typeof item.distanceKm === 'number' && (
                            <View style={[styles.distanceBadge, { backgroundColor: '#10B98118' }]}>
                                <Text style={[styles.distanceBadgeText, { color: '#10B981' }]}>
                                    {item.distanceKm < 1 ? `${Math.round(item.distanceKm * 1000)} m` : `${item.distanceKm.toFixed(1)} km`}
                                </Text>
                            </View>
                        )}
                    </View>

                    <View style={styles.metaRow}>
                        <Calendar size={15} color={colors.textSecondary} />
                        <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>{item.date}</Text>
                    </View>

                    {!!item.cashPrize && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, backgroundColor: '#10B98115', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, alignSelf: 'flex-start' }}>
                            <Text style={{ fontSize: 13 }}>💰</Text>
                            <Text style={{ color: '#10B981', fontWeight: '700', fontSize: 12 }}>Reward: {item.cashPrize}</Text>
                        </View>
                    )}

                    <Text style={[styles.description, { color: colors.textSecondary }]} numberOfLines={2}>
                        {item.description}
                    </Text>

                    <View style={[styles.footer, { borderTopColor: colors.border }]}>
                        {!token ? (
                            <Text style={{ color: colors.primary, fontSize: 12, fontWeight: '700' }}>
                                🔐 Login to see message & call options
                            </Text>
                        ) : item.exposePhoneNumber && item.contactInfo ? (
                            <Text style={{ color: '#10B981', fontSize: 12, fontWeight: '700' }}>
                                📞 Direct Call: {item.contactInfo}
                            </Text>
                        ) : (
                            <Text style={{ color: colors.textSecondary, fontSize: 12, fontWeight: '600' }}>
                                🔒 In-App Call & Message
                            </Text>
                        )}
                        <ChevronRight size={18} color={colors.textSecondary} />
                    </View>
                </Card>
            </TouchableOpacity>
        );
    };

    const activeAccent = activeSection === 'LOST' ? '#3B82F6' : '#10B981';

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                style={{ flex: 1, minHeight: 0 }}
            >
                {/* Top Flush Partition Selector (Full mobile width, capped at maxWidth 800 on PC/Web) */}
                <View style={[styles.partitionWrapper, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
                    <View style={styles.partitionBar}>
                        <TouchableOpacity
                            activeOpacity={0.85}
                            onPress={() => setActiveSection('LOST')}
                            style={[
                                styles.partitionTab,
                                {
                                    borderRightWidth: 1,
                                    borderRightColor: colors.border,
                                    backgroundColor: activeSection === 'LOST' ? '#3B82F614' : colors.surface,
                                    borderBottomWidth: activeSection === 'LOST' ? 3 : 0,
                                    borderBottomColor: '#3B82F6',
                                },
                            ]}
                        >
                            <View style={styles.partitionTitleRow}>
                                <Search size={17} color={activeSection === 'LOST' ? '#3B82F6' : colors.textSecondary} />
                                <Text style={[styles.partitionLabel, { color: activeSection === 'LOST' ? '#3B82F6' : colors.text }]}>
                                    I Lost
                                </Text>
                                <View style={[styles.countPill, { backgroundColor: activeSection === 'LOST' ? '#3B82F622' : colors.background }]}>
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: activeSection === 'LOST' ? '#3B82F6' : colors.textSecondary }}>
                                        {reportedItems.length}
                                    </Text>
                                </View>
                            </View>
                            <Text style={[styles.partitionSub, { color: colors.textSecondary }]} numberOfLines={1}>
                                Claim found items
                            </Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                            activeOpacity={0.85}
                            onPress={() => setActiveSection('FOUND')}
                            style={[
                                styles.partitionTab,
                                {
                                    backgroundColor: activeSection === 'FOUND' ? '#10B98114' : colors.surface,
                                    borderBottomWidth: activeSection === 'FOUND' ? 3 : 0,
                                    borderBottomColor: '#10B981',
                                },
                            ]}
                        >
                            <View style={styles.partitionTitleRow}>
                                <MapPin size={17} color={activeSection === 'FOUND' ? '#10B981' : colors.textSecondary} />
                                <Text style={[styles.partitionLabel, { color: activeSection === 'FOUND' ? '#10B981' : colors.text }]}>
                                    I Found
                                </Text>
                                <View style={[styles.countPill, { backgroundColor: activeSection === 'FOUND' ? '#10B98122' : colors.background }]}>
                                    <Text style={{ fontSize: 11, fontWeight: '700', color: activeSection === 'FOUND' ? '#10B981' : colors.textSecondary }}>
                                        {complaints.length}
                                    </Text>
                                </View>
                            </View>
                            <Text style={[styles.partitionSub, { color: colors.textSecondary }]} numberOfLines={1}>
                                Match lost complaints
                            </Text>
                        </TouchableOpacity>
                    </View>
                </View>

                {/* Search + Filter + Direct "+ New" Action Toolbar */}
                <View style={[styles.toolbarOuter, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
                    <View style={styles.toolbarInner}>
                        <View style={styles.searchRow}>
                            <View style={[styles.searchBox, { backgroundColor: colors.background, borderColor: colors.border }]}>
                                <AppTextInput
                                    style={[styles.searchInput, { color: colors.text }]}
                                    placeholder={activeSection === 'LOST' ? 'Search reported found items...' : 'Search lost complaints...'}
                                    value={currentQuery}
                                    onChangeText={setCurrentQuery}
                                    returnKeyType="search"
                                    onSubmitEditing={() => fetchFeed()}
                                />
                                {!!currentQuery && (
                                    <TouchableOpacity
                                        onPress={() => {
                                            if (activeSection === 'LOST') {
                                                setLostQuery('');
                                                fetchFeed({ lostQ: '' });
                                            } else {
                                                setFoundQuery('');
                                                fetchFeed({ foundQ: '' });
                                            }
                                        }}
                                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                    >
                                        <X size={16} color={colors.textSecondary} />
                                    </TouchableOpacity>
                                )}
                            </View>

                            <TouchableOpacity
                                onPress={() => fetchFeed()}
                                style={[styles.squareIconBtn, { backgroundColor: activeAccent }]}
                                activeOpacity={0.85}
                            >
                                <Search size={18} color="#FFF" />
                            </TouchableOpacity>

                            <TouchableOpacity
                                onPress={() => setShowFilters((v) => !v)}
                                style={[
                                    styles.squareIconBtn,
                                    {
                                        borderWidth: 1,
                                        borderColor: showFilters || hasCustomFilter ? activeAccent : colors.border,
                                        backgroundColor: showFilters || hasCustomFilter ? activeAccent + '18' : colors.background,
                                    },
                                ]}
                                activeOpacity={0.85}
                            >
                                <SlidersHorizontal size={18} color={showFilters || hasCustomFilter ? activeAccent : colors.text} />
                            </TouchableOpacity>

                            <TouchableOpacity
                                onPress={() => navigateOnce(activeSection === 'LOST' ? '/victim/search' : '/founder/report')}
                                style={[styles.newBtn, { backgroundColor: activeAccent }]}
                                activeOpacity={0.85}
                            >
                                <Plus size={16} color="#FFF" />
                                <Text style={styles.newBtnText}>New</Text>
                            </TouchableOpacity>
                        </View>

                        {/* Active Filter Summary + Quick Context */}
                        <View style={styles.statusStrip}>
                            <View style={[styles.filterPill, { backgroundColor: activeAccent + '14', borderColor: activeAccent + '45' }]}>
                                <Text style={{ color: activeAccent, fontSize: 11, fontWeight: '700' }}>
                                    {activeFilterSummary()}
                                </Text>
                            </View>
                            {hasCustomFilter && (
                                <TouchableOpacity
                                    onPress={() => {
                                        setFilterType('RADIUS');
                                        setFilterRadius('All');
                                        setSelectedCategory('All');
                                        setSelectedCommunity(null);
                                        setSelectedOrg(null);
                                        fetchFeed({ type: 'RADIUS', radius: 'All', category: 'All', community: null, org: null });
                                    }}
                                >
                                    <Text style={{ color: colors.textSecondary, fontSize: 11, fontWeight: '600' }}>Reset filters</Text>
                                </TouchableOpacity>
                            )}
                            <Text style={{ marginLeft: 'auto', fontSize: 11, color: colors.textSecondary }}>
                                {activeSection === 'LOST' ? 'Tap New to file lost complaint' : 'Tap New to report found item'}
                            </Text>
                        </View>

                        {locationHint && filterType === 'RADIUS' && (
                            <View style={[styles.locationBanner, { backgroundColor: '#F59E0B18', borderColor: '#F59E0B60' }]}>
                                <Navigation size={15} color="#D97706" />
                                <Text style={[styles.locationBannerText, { color: colors.text }]}>{locationHint}</Text>
                                <TouchableOpacity
                                    style={[styles.turnOnBtn, { backgroundColor: activeAccent }]}
                                    onPress={() => requestTurnOnLocation(locationIssue || 'services_disabled')}
                                >
                                    <Text style={styles.turnOnBtnText}>Turn On</Text>
                                </TouchableOpacity>
                            </View>
                        )}

                        {/* Expandable Filter Panel (Scope + Distance + Category) */}
                        {showFilters && (
                            <View style={[styles.filterPanel, { backgroundColor: colors.background, borderColor: colors.border }]}>
                                <Text style={[styles.filterLabel, { color: colors.text }]}>Category</Text>
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                                    {CATEGORIES.map((cat) => {
                                        const active = selectedCategory === cat;
                                        return (
                                            <TouchableOpacity
                                                key={cat}
                                                style={[
                                                    styles.chip,
                                                    {
                                                        borderColor: active ? activeAccent : colors.border,
                                                        backgroundColor: active ? activeAccent : colors.surface,
                                                    },
                                                ]}
                                                onPress={() => setSelectedCategory(cat)}
                                            >
                                                <Text style={{ color: active ? '#FFF' : colors.text, fontSize: 12, fontWeight: '600' }}>
                                                    {cat}
                                                </Text>
                                            </TouchableOpacity>
                                        );
                                    })}
                                </ScrollView>

                                <Text style={[styles.filterLabel, { color: colors.text, marginTop: 10 }]}>Search Scope</Text>
                                <View style={styles.scopeRow}>
                                    <TouchableOpacity
                                        style={[styles.scopeBtn, { borderColor: filterType === 'RADIUS' ? activeAccent : colors.border, backgroundColor: filterType === 'RADIUS' ? activeAccent + '15' : colors.surface }]}
                                        onPress={() => setFilterType('RADIUS')}
                                    >
                                        <Text style={{ color: filterType === 'RADIUS' ? activeAccent : colors.text, fontSize: 12, fontWeight: '700' }}>📍 Distance</Text>
                                    </TouchableOpacity>
                                    {comms.length > 0 && (
                                        <TouchableOpacity
                                            style={[styles.scopeBtn, { borderColor: filterType === 'COMMUNITY' ? activeAccent : colors.border, backgroundColor: filterType === 'COMMUNITY' ? activeAccent + '15' : colors.surface }]}
                                            onPress={() => setFilterType('COMMUNITY')}
                                        >
                                            <Text style={{ color: filterType === 'COMMUNITY' ? activeAccent : colors.text, fontSize: 12, fontWeight: '700' }}>👥 Community</Text>
                                        </TouchableOpacity>
                                    )}
                                    {orgs.length > 0 && (
                                        <TouchableOpacity
                                            style={[styles.scopeBtn, { borderColor: filterType === 'ORGANIZATION' ? activeAccent : colors.border, backgroundColor: filterType === 'ORGANIZATION' ? activeAccent + '15' : colors.surface }]}
                                            onPress={() => setFilterType('ORGANIZATION')}
                                        >
                                            <Text style={{ color: filterType === 'ORGANIZATION' ? activeAccent : colors.text, fontSize: 12, fontWeight: '700' }}>🏢 Org</Text>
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
                                                            borderColor: active ? activeAccent : colors.border,
                                                            backgroundColor: active ? activeAccent : colors.surface,
                                                        },
                                                    ]}
                                                    onPress={() => setFilterRadius(r)}
                                                >
                                                    <Text style={{ color: active ? '#FFF' : colors.text, fontSize: 12, fontWeight: '600' }}>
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
                                                        borderColor: selectedCommunity?.id === c.id ? activeAccent : colors.border,
                                                        backgroundColor: selectedCommunity?.id === c.id ? activeAccent + '15' : colors.surface,
                                                    },
                                                ]}
                                                onPress={() => setSelectedCommunity(c)}
                                            >
                                                <Text style={{ color: selectedCommunity?.id === c.id ? activeAccent : colors.text, fontWeight: '600', fontSize: 13 }}>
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
                                                        borderColor: selectedOrg?.id === o.id ? activeAccent : colors.border,
                                                        backgroundColor: selectedOrg?.id === o.id ? activeAccent + '15' : colors.surface,
                                                    },
                                                ]}
                                                onPress={() => setSelectedOrg(o)}
                                            >
                                                <Text style={{ color: selectedOrg?.id === o.id ? activeAccent : colors.text, fontWeight: '600', fontSize: 13 }}>
                                                    {o.name}
                                                </Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                )}

                                <TouchableOpacity
                                    style={[styles.applyBtn, { backgroundColor: activeAccent }]}
                                    onPress={() => {
                                        setShowFilters(false);
                                        fetchFeed({ promptLocation: filterType === 'RADIUS' && filterRadius !== 'All' });
                                    }}
                                >
                                    <Text style={{ color: '#FFF', fontWeight: '700', fontSize: 13 }}>Apply Filter & Search</Text>
                                </TouchableOpacity>
                            </View>
                        )}
                    </View>
                </View>

                {/* Active Section Feed */}
                {loading ? (
                    <View style={styles.loadingWrap}>
                        <ActivityIndicator size="large" color={activeAccent} />
                    </View>
                ) : activeSection === 'LOST' ? (
                    <View style={styles.feedWrap}>
                        <FlatList
                            data={reportedItems}
                            keyExtractor={(item) => item.id}
                            renderItem={renderReportedItemCard}
                            key={`lost-${numColumns}`}
                            numColumns={numColumns}
                            contentContainerStyle={styles.listContent}
                            columnWrapperStyle={numColumns > 1 ? styles.columnWrapper : undefined}
                            keyboardShouldPersistTaps="handled"
                            refreshControl={
                                <RefreshControl
                                    refreshing={refreshing}
                                    onRefresh={() => {
                                        setRefreshing(true);
                                        fetchFeed({ silent: true });
                                    }}
                                    tintColor="#3B82F6"
                                />
                            }
                            ListEmptyComponent={
                                <View style={styles.emptyWrap}>
                                    <Text style={[styles.emptyTitle, { color: colors.text }]}>
                                        {lostQuery.trim() || hasCustomFilter ? 'No matching found items' : 'No reported found items yet'}
                                    </Text>
                                    <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                        File a new lost-item complaint so you get notified as soon as someone reports finding it.
                                    </Text>
                                    <TouchableOpacity
                                        style={[styles.emptyCtaBtn, { backgroundColor: '#3B82F6' }]}
                                        onPress={() => navigateOnce('/victim/search')}
                                    >
                                        <Plus size={16} color="#FFF" />
                                        <Text style={{ color: '#FFF', fontWeight: '700', fontSize: 14 }}>File New Lost Complaint</Text>
                                    </TouchableOpacity>
                                </View>
                            }
                        />
                    </View>
                ) : (
                    <View style={styles.feedWrap}>
                        <FlatList
                            data={complaints}
                            keyExtractor={(item) => item.id}
                            renderItem={renderComplaintCard}
                            key={`found-${numColumns}`}
                            numColumns={numColumns}
                            contentContainerStyle={styles.listContent}
                            columnWrapperStyle={numColumns > 1 ? styles.columnWrapper : undefined}
                            keyboardShouldPersistTaps="handled"
                            refreshControl={
                                <RefreshControl
                                    refreshing={refreshing}
                                    onRefresh={() => {
                                        setRefreshing(true);
                                        fetchFeed({ silent: true });
                                    }}
                                    tintColor="#10B981"
                                />
                            }
                            ListEmptyComponent={
                                <View style={styles.emptyWrap}>
                                    <Text style={[styles.emptyTitle, { color: colors.text }]}>
                                        {foundQuery.trim() || hasCustomFilter ? 'No matching complaints' : 'No open lost complaints yet'}
                                    </Text>
                                    <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                                        If you found an item that is not listed here, report it directly so the owner can verify and claim it.
                                    </Text>
                                    <TouchableOpacity
                                        style={[styles.emptyCtaBtn, { backgroundColor: '#10B981' }]}
                                        onPress={() => navigateOnce('/founder/report')}
                                    >
                                        <Plus size={16} color="#FFF" />
                                        <Text style={{ color: '#FFF', fontWeight: '700', fontSize: 14 }}>Report New Found Item</Text>
                                    </TouchableOpacity>
                                </View>
                            }
                        />
                    </View>
                )}
            </KeyboardAvoidingView>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    partitionWrapper: {
        width: '100%',
        borderBottomWidth: 1,
        alignItems: 'center',
    },
    partitionBar: {
        width: '100%',
        maxWidth: 800,
        flexDirection: 'row',
    },
    partitionTab: {
        flex: 1,
        paddingVertical: 12,
        paddingHorizontal: 10,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 0,
    },
    partitionTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    partitionLabel: {
        fontSize: 16,
        fontWeight: '800',
    },
    partitionSub: {
        fontSize: 11,
        marginTop: 2,
    },
    countPill: {
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 10,
    },
    toolbarOuter: {
        width: '100%',
        borderBottomWidth: 1,
        alignItems: 'center',
    },
    toolbarInner: {
        width: '100%',
        maxWidth: 800,
        paddingHorizontal: 14,
        paddingVertical: 10,
        gap: 8,
    },
    searchRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    searchBox: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 10,
        height: 42,
    },
    searchInput: {
        flex: 1,
        fontSize: 14,
        height: '100%',
    },
    squareIconBtn: {
        width: 42,
        height: 42,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
    },
    newBtn: {
        height: 42,
        paddingHorizontal: 12,
        borderRadius: 10,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    newBtnText: {
        color: '#FFF',
        fontSize: 13,
        fontWeight: '700',
    },
    statusStrip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
    },
    filterPill: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 8,
        borderWidth: 1,
    },
    locationBanner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 10,
        borderWidth: 1,
    },
    locationBannerText: {
        flex: 1,
        fontSize: 12,
    },
    turnOnBtn: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 7,
    },
    turnOnBtnText: {
        color: '#FFF',
        fontSize: 11,
        fontWeight: '700',
    },
    filterPanel: {
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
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
        paddingHorizontal: 11,
        paddingVertical: 6,
        borderRadius: 16,
        borderWidth: 1,
    },
    scopeRow: {
        flexDirection: 'row',
        gap: 8,
    },
    scopeBtn: {
        flex: 1,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        alignItems: 'center',
    },
    selectRow: {
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
    },
    applyBtn: {
        marginTop: 12,
        paddingVertical: 10,
        borderRadius: 9,
        alignItems: 'center',
    },
    loadingWrap: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    feedWrap: {
        flex: 1,
        width: '100%',
        maxWidth: 800,
        alignSelf: 'center',
        minHeight: 0,
    },
    listContent: {
        padding: 14,
        paddingBottom: 40,
        gap: 14,
    },
    columnWrapper: {
        gap: 14,
        justifyContent: 'space-between',
    },
    cardWrapper: {
        flex: 1,
    },
    card: {
        padding: 14,
    },
    itemImage: {
        width: '100%',
        aspectRatio: 4 / 3,
        borderRadius: 10,
        marginBottom: 10,
    },
    noImagePlaceholder: {
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    noImageText: {
        fontSize: 12,
        fontWeight: '500',
    },
    itemHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        marginBottom: 4,
    },
    itemName: {
        fontSize: 17,
        fontWeight: '700',
        flex: 1,
    },
    badge: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 8,
    },
    badgeText: {
        fontSize: 11,
        fontWeight: '700',
    },
    categoryChip: {
        fontSize: 12,
        fontWeight: '600',
        marginBottom: 4,
    },
    metaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginTop: 3,
    },
    itemMeta: {
        fontSize: 13,
    },
    distanceBadge: {
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 6,
    },
    distanceBadgeText: {
        fontSize: 11,
        fontWeight: '700',
    },
    description: {
        fontSize: 13,
        lineHeight: 19,
        marginTop: 8,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderTopWidth: 1,
        marginTop: 10,
        paddingTop: 10,
    },
    emptyWrap: {
        alignItems: 'center',
        paddingTop: 56,
        paddingHorizontal: 28,
        gap: 10,
    },
    emptyTitle: {
        fontSize: 18,
        fontWeight: '700',
        textAlign: 'center',
    },
    emptyDesc: {
        fontSize: 14,
        textAlign: 'center',
        lineHeight: 20,
    },
    emptyCtaBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 18,
        paddingVertical: 11,
        borderRadius: 10,
        marginTop: 6,
    },
});
