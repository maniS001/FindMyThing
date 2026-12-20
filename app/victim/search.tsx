import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ArrowLeft, Lock, MapPin, PackageCheck, ShieldCheck } from 'lucide-react-native';
import { useState, useEffect, useCallback } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View, TouchableOpacity, ActivityIndicator, Alert, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../../components/Button';
import CategoryPicker from '../../components/CategoryPicker';
import DatePicker from '../../components/DatePicker';
import DesktopNavbar from '../../components/DesktopNavbar';
import FloatingDock from '../../components/FloatingDock';
import TimePicker from '../../components/TimePicker';
import CustomImagePicker from '../../components/ImagePicker';
import ContactPhoneCard from '../../components/ContactPhoneCard';
import ComplaintAdModal from '../../components/ComplaintAdModal';
import Input from '../../components/Input';
import LocationPicker from '../../components/LocationPicker';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { API_URL } from '../../constants/api';
import { addComplaint, aiSearchItems, Item, searchReportedItems } from '../../store';
import { combineDateAndTime } from '../../utils/dateTimeHelpers';
import { setPrefetchedSearchResults } from '../../utils/searchCache';

const BROWSE_CATEGORIES = [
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

export default function SearchLostItem() {
    const router = useRouter();
    const { colors } = useTheme();
    const { token, user } = useAuth();

    const [form, setForm] = useState({
        name: '',
        category: '',
        location: '',
        description: '',
        contactInfo: '',
        imageUris: [] as string[],
    });
    const [locationCoords, setLocationCoords] = useState<{ lat: number; lon: number } | null>(null);
    const [exposePhoneNumber, setExposePhoneNumber] = useState(false);
    const [errors, setErrors] = useState({ name: '', location: '' });
    const [date, setDate] = useState(new Date());
    const [lostTime, setLostTime] = useState('');
    const [aiLoading, setAiLoading] = useState(false);
    const [adModalVisible, setAdModalVisible] = useState(false);
    const [autoFiling, setAutoFiling] = useState(false);
    const [aiFeedback, setAiFeedback] = useState<{ issues: string[]; suggestions: string[] } | null>(null);
    const [isGeneratingDesc, setIsGeneratingDesc] = useState(false);

    // Cash prize
    const [cashPrize, setCashPrize] = useState('');

    // Browse all reported found items directly from I Lost page
    const [browseCategory, setBrowseCategory] = useState('All');
    const [reportedBrowseItems, setReportedBrowseItems] = useState<Item[]>([]);
    const [loadingReported, setLoadingReported] = useState(true);

    // Notification target
    const [comms, setComms] = useState<any[]>([]);
    const [orgs, setOrgs] = useState<any[]>([]);
    const [notificationType, setNotificationType] = useState<'RADIUS' | 'COMMUNITY' | 'ORGANIZATION'>('RADIUS');
    const [notifyRadius, setNotifyRadius] = useState('5');
    const [selectedCommunity, setSelectedCommunity] = useState<any | null>(null);
    const [selectedOrg, setSelectedOrg] = useState<any | null>(null);

    useEffect(() => {
        AsyncStorage.getItem('findmything_preferred_radius').then((r) => {
            if (r && ['1', '2', '5', '10'].includes(r)) setNotifyRadius(r);
        }).catch(() => {});
        if (token) {
            fetch(`${API_URL}/users/me/communities`, { headers: { Authorization: `Bearer ${token}` } })
                .then(r => { if (!r.ok) throw new Error(); return r.json(); })
                .then(d => setComms(Array.isArray(d) ? d : []))
                .catch(() => {});
            fetch(`${API_URL}/users/me/orgs`, { headers: { Authorization: `Bearer ${token}` } })
                .then(r => { if (!r.ok) throw new Error(); return r.json(); })
                .then(d => setOrgs(Array.isArray(d) ? d : []))
                .catch(() => {});

            // Restore filled search/complaint draft after returning from Login so user can review and tap Find Item cleanly
            AsyncStorage.getItem('pendingSearchFormDraft').then((raw) => {
                if (!raw) return;
                try {
                    const draft = JSON.parse(raw);
                    if (draft?.form) setForm(draft.form);
                    if (draft?.locationCoords) setLocationCoords(draft.locationCoords);
                    if (draft?.date) setDate(new Date(draft.date));
                    if (typeof draft?.lostTime === 'string') setLostTime(draft.lostTime);
                    if (typeof draft?.cashPrize === 'string') setCashPrize(draft.cashPrize);
                    if (draft?.notificationType) setNotificationType(draft.notificationType);
                    if (draft?.notifyRadius) setNotifyRadius(draft.notifyRadius);
                    if (draft?.selectedCommunity) setSelectedCommunity(draft.selectedCommunity);
                    if (draft?.selectedOrg) setSelectedOrg(draft.selectedOrg);
                    AsyncStorage.removeItem('pendingSearchFormDraft').catch(() => {});
                } catch {}
            }).catch(() => {});
        }
    }, [token]);

    useEffect(() => {
        let active = true;
        setLoadingReported(true);
        searchReportedItems(
            '',
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            browseCategory === 'All' ? undefined : browseCategory
        )
            .then((items) => {
                if (active) setReportedBrowseItems(items);
            })
            .catch(() => {})
            .finally(() => {
                if (active) setLoadingReported(false);
            });
        return () => { active = false; };
    }, [browseCategory, token]);

    const saveSearchDraftForLogin = async (hintMsg: string) => {
        await AsyncStorage.setItem('pendingSearchFormDraft', JSON.stringify({
            form,
            locationCoords,
            date: date.toISOString(),
            lostTime,
            cashPrize,
            notificationType,
            notifyRadius,
            selectedCommunity,
            selectedOrg,
        })).catch(() => {});
        router.push({
            pathname: '/auth/login',
            params: {
                redirect: '/victim/search',
                hint: hintMsg,
            },
        } as never);
    };

    const handleAutoGenerate = async () => {
        if (!token || !user) {
            await saveSearchDraftForLogin('Sign in to use AI auto-generated descriptions.');
            return;
        }
        if (!form.name || !form.category || !form.location) {
            Alert.alert('Missing Info', 'Please fill Item Name, Category, and Location first.');
            return;
        }
        setIsGeneratingDesc(true);
        try {
            const res = await fetch(`${API_URL}/ai/generate-description`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    name: form.name,
                    category: form.category,
                    location: form.location,
                    date: date.toISOString().split('T')[0],
                    role: 'victim'   // ensures "I lost my..." perspective
                })
            });
            const data = await res.json();
            if (data.description) {
                setForm({ ...form, description: data.description });
            }
        } catch (e) {
            console.error(e);
        } finally {
            setIsGeneratingDesc(false);
        }
    };

    const handleSearch = async () => {
        const newErrors = {
            name: !form.name ? 'Item name is required' : '',
            location: !form.location ? 'Location is required' : '',
        };
        setErrors(newErrors);
        if (newErrors.name || newErrors.location) return;

        if (notificationType === 'COMMUNITY' && !selectedCommunity) {
            Alert.alert('Select Community', 'Please select a community to notify.');
            return;
        }
        if (notificationType === 'ORGANIZATION' && !selectedOrg) {
            Alert.alert('Select Organization', 'Please select an organization to notify.');
            return;
        }

        // Non-signed-in users: skip AI features completely; ask to log in before AI verification & complaint filing
        if (token && user) {
            setAiLoading(true);
            setAiFeedback(null);
            try {
                const aiRes = await fetch(`${API_URL}/ai/validate-complaint`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({
                        name: form.name.trim(),
                        category: form.category,
                        description: form.description.trim(),
                        location: form.location.trim(),
                        date: date.toISOString().split('T')[0]
                    }),
                });
                const aiData = await aiRes.json();
                if (!aiData.valid) {
                    // Filter out any date-related issues the AI might sneak in
                    const filteredIssues = (aiData.issues || []).filter(
                        (i: string) => !/(date|future|past|time|when)/i.test(i)
                    );
                    if (filteredIssues.length > 0) {
                        setAiFeedback({
                            issues: filteredIssues,
                            suggestions: aiData.suggestions || []
                        });
                        setAiLoading(false);
                        return;
                    }
                }
            } catch {
                // AI unavailable — allow search
            }
        } else {
            setAiLoading(true);
            setAiFeedback(null);
        }

        // Search found items (uses local matching for guests, Gemini + local for authenticated users)
        try {
            const items = await aiSearchItems({
                name: form.name.trim(),
                category: form.category,
                location: form.location.trim(),
                description: form.description.trim(),
            });

            if (items.length === 0) {
                setAiLoading(false);
                if (!token || !user) {
                    await saveSearchDraftForLogin('Sign in to verify with AI and file your lost-item complaint.');
                    return;
                }
                setAdModalVisible(true);
                return;
            }

            const cacheKey = `search_${Date.now()}`;
            setPrefetchedSearchResults(cacheKey, items);
            setAiLoading(false);

            const trimmedPhone = form.contactInfo.trim();
            router.push({
                pathname: '/victim/results',
                params: {
                    ...form,
                    name: form.name.trim(),
                    location: form.location.trim(),
                    description: form.description.trim(),
                    contactInfo: trimmedPhone,
                    exposePhoneNumber: trimmedPhone ? 'true' : 'false',
                    latitude: locationCoords ? String(locationCoords.lat) : '',
                    longitude: locationCoords ? String(locationCoords.lon) : '',
                    date: combineDateAndTime(date, lostTime),
                    imageUris: JSON.stringify(form.imageUris),
                    cashPrize: cashPrize.trim() || '',
                    notifyRadius: notificationType === 'RADIUS' ? notifyRadius : '',
                    targetCommunityId: notificationType === 'COMMUNITY' ? selectedCommunity?.id || '' : '',
                    targetOrganizationId: notificationType === 'ORGANIZATION' ? selectedOrg?.id || '' : '',
                    searchCacheKey: cacheKey,
                }
            });
        } catch {
            setAiLoading(false);
            Alert.alert('Search Error', 'Could not search found items right now. Please try again.');
        }
    };

    const completeAutoComplaint = useCallback(async () => {
        if (autoFiling) return;
        setAutoFiling(true);
        try {
            const { convertImagesToBase64 } = await import('../../utils/imageUtils');
            const base64Images = form.imageUris.length > 0
                ? await convertImagesToBase64(form.imageUris)
                : [];
            const trimmedPhone = form.contactInfo.trim();

            await addComplaint({
                name: form.name.trim(),
                category: form.category || '',
                location: form.location.trim(),
                date: combineDateAndTime(date, lostTime),
                description: form.description.trim(),
                contactInfo: trimmedPhone || undefined,
                exposePhoneNumber: Boolean(trimmedPhone),
                latitude: locationCoords ? locationCoords.lat : undefined,
                longitude: locationCoords ? locationCoords.lon : undefined,
                imageUris: base64Images,
                userId: user?.id,
                cashPrize: cashPrize.trim() || undefined,
                notifyRadius: notificationType === 'RADIUS' ? parseInt(notifyRadius, 10) : undefined,
                targetCommunityId: notificationType === 'COMMUNITY' ? selectedCommunity?.id || undefined : undefined,
                targetOrganizationId: notificationType === 'ORGANIZATION' ? selectedOrg?.id || undefined : undefined,
            });
            await AsyncStorage.removeItem('pendingSearchComplaintDraft').catch(() => {});
            setAdModalVisible(false);
            router.replace({
                pathname: '/success',
                params: {
                    type: 'complaint',
                    message: 'No matching found items were found right now, so your lost-item complaint was automatically filed! We will notify you as soon as someone reports a match.',
                },
            });
        } catch {
            setAdModalVisible(false);
            Alert.alert('Error', 'Failed to file complaint. Please try again.');
        } finally {
            setAutoFiling(false);
        }
    }, [autoFiling, cashPrize, date, form, locationCoords, lostTime, notificationType, notifyRadius, router, selectedCommunity, selectedOrg, user?.id]);

    const { width } = useWindowDimensions();
    const isDesktopWeb = Platform.OS === 'web' && width >= 960;

    const BOUNTY_PRESETS = ['₹500', '₹1,000', '₹2,500', '₹5,000'];

    const LeftCategoryAndPhoto = (
        <View style={{ gap: 16 }}>
            <View style={[styles.stitchCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <CategoryPicker
                    label="What category did you lose?"
                    value={form.category}
                    onChange={(category) => setForm({ ...form, category })}
                />
            </View>

            <View style={[styles.stitchCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <CustomImagePicker
                    label="Upload Photos (Optional)"
                    onImagesSelected={(uris) => setForm({ ...form, imageUris: uris })}
                    initialImages={form.imageUris}
                />
            </View>

            <View style={[styles.trustCard, { backgroundColor: colors.surfaceVariant }]}>
                <View style={[styles.trustIconCircle, { backgroundColor: colors.surface }]}>
                    <ShieldCheck size={19} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                    <Text style={[styles.trustTitle, { color: colors.text }]}>Safe, Direct Handoffs</Text>
                    <Text style={[styles.trustSub, { color: colors.textSecondary }]}>
                        Your phone number stays hidden unless you opt in. Any reward is settled directly in person.
                    </Text>
                </View>
            </View>
        </View>
    );

    const RightDetailsForm = (
        <View style={[styles.stitchCard, { backgroundColor: colors.surface, borderColor: colors.border, gap: 8 }]}>
            <Input
                label="What did you lose? *"
                placeholder="e.g., Keys, Wallet, Phone"
                value={form.name}
                onChangeText={(text) => {
                    setForm({ ...form, name: text });
                    if (errors.name) setErrors({ ...errors, name: '' });
                }}
                error={errors.name}
            />

            <LocationPicker
                label="Where did you lose it? *"
                value={form.location}
                placeholder="Choose Current Location or Select on Map"
                onChange={(location, coords) => {
                    setForm({ ...form, location });
                    setLocationCoords(coords ? { lat: coords.latitude, lon: coords.longitude } : null);
                    if (errors.location) setErrors({ ...errors, location: '' });
                }}
            />

            <View style={isDesktopWeb ? styles.twoColRow : undefined}>
                <View style={isDesktopWeb ? { flex: 1 } : undefined}>
                    <DatePicker
                        label="When did you lose it?"
                        value={date}
                        onChange={setDate}
                    />
                </View>
                <View style={isDesktopWeb ? { flex: 1 } : undefined}>
                    <TimePicker
                        label="Time Lost (Optional)"
                        value={lostTime}
                        onChange={setLostTime}
                    />
                </View>
            </View>

            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 4 }}>
                <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, flex: 1 }}>Description</Text>
                <TouchableOpacity
                    onPress={handleAutoGenerate}
                    disabled={isGeneratingDesc}
                    style={{ backgroundColor: colors.surfaceVariant, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 9999, flexDirection: 'row', alignItems: 'center', gap: 6 }}
                >
                    {isGeneratingDesc ? <ActivityIndicator size="small" color={colors.primary} /> : null}
                    <Text style={{ color: colors.primary, fontSize: 12, fontWeight: '600' }}>
                        {isGeneratingDesc ? 'Generating...' : '✨ Auto-Generate'}
                    </Text>
                </TouchableOpacity>
            </View>
            <Input
                placeholder="Additional details..."
                value={form.description}
                onChangeText={(text) => setForm({ ...form, description: text })}
                multiline
                numberOfLines={5}
            />

            <ContactPhoneCard
                phone={form.contactInfo}
                onChangePhone={(text) => setForm({ ...form, contactInfo: text })}
                exposePhone={exposePhoneNumber}
                onToggleExpose={setExposePhoneNumber}
            />

            {/* Optional Reward Presets + Custom Input */}
            <View style={[styles.subPanel, { backgroundColor: colors.surfaceLow, borderColor: colors.border }]}>
                <View style={styles.sectionHeader}>
                    <Text style={{ fontSize: 18 }}>💰</Text>
                    <View style={{ marginLeft: 10, flex: 1 }}>
                        <Text style={[styles.sectionTitle, { color: colors.text }]}>Optional Reward</Text>
                        <Text style={[styles.sectionDesc, { color: colors.textSecondary }]}>
                            Announce a reward to encourage finders (paid directly at handoff)
                        </Text>
                    </View>
                </View>
                <View style={styles.bountyPresetsRow}>
                    {BOUNTY_PRESETS.map((preset) => {
                        const active = cashPrize.trim() === preset;
                        return (
                            <TouchableOpacity
                                key={preset}
                                onPress={() => setCashPrize(active ? '' : preset)}
                                style={[
                                    styles.bountyPresetPill,
                                    {
                                        backgroundColor: active ? colors.primary : colors.surfaceContainer,
                                    },
                                ]}
                            >
                                <Text style={{ color: active ? '#FFFFFF' : colors.text, fontSize: 12.5, fontWeight: '700' }}>
                                    {preset}
                                </Text>
                            </TouchableOpacity>
                        );
                    })}
                </View>
                <Input
                    placeholder="Or enter custom reward (e.g. ₹1500)..."
                    value={cashPrize}
                    onChangeText={setCashPrize}
                />
                {cashPrize.trim() !== '' && (
                    <View style={[styles.previewBadge, { backgroundColor: colors.secondaryContainer, borderColor: colors.secondary }]}>
                        <Text style={{ color: colors.secondaryText, fontWeight: '700', fontSize: 12.5 }}>
                            Reward shown on item card: {cashPrize}
                        </Text>
                    </View>
                )}
            </View>

            {/* Notification Target Section */}
            <View style={[styles.subPanel, { backgroundColor: colors.surfaceLow, borderColor: colors.border }]}>
                <View style={styles.sectionHeader}>
                    <Text style={{ fontSize: 18 }}>📢</Text>
                    <View style={{ marginLeft: 10, flex: 1 }}>
                        <Text style={[styles.sectionTitle, { color: colors.text }]}>Who to Notify</Text>
                        <Text style={[styles.sectionDesc, { color: colors.textSecondary }]}>
                            Choose who gets alerted about your lost item
                        </Text>
                    </View>
                </View>

                <View style={styles.typeRow}>
                    <TouchableOpacity
                        style={[styles.typeBtn, {
                            borderColor: notificationType === 'RADIUS' ? colors.primary : colors.border,
                            backgroundColor: notificationType === 'RADIUS' ? colors.surfaceVariant : colors.surface
                        }]}
                        onPress={() => setNotificationType('RADIUS')}
                    >
                        <Text style={{ fontSize: 16 }}>📍</Text>
                        <Text style={[styles.typeTxt, { color: notificationType === 'RADIUS' ? colors.primary : colors.text }]}>Nearby</Text>
                    </TouchableOpacity>

                    {comms.length > 0 && (
                        <TouchableOpacity
                            style={[styles.typeBtn, {
                                borderColor: notificationType === 'COMMUNITY' ? colors.primary : colors.border,
                                backgroundColor: notificationType === 'COMMUNITY' ? colors.surfaceVariant : colors.surface
                            }]}
                            onPress={() => setNotificationType('COMMUNITY')}
                        >
                            <Text style={{ fontSize: 16 }}>👥</Text>
                            <Text style={[styles.typeTxt, { color: notificationType === 'COMMUNITY' ? colors.primary : colors.text }]}>Community</Text>
                        </TouchableOpacity>
                    )}

                    {orgs.length > 0 && (
                        <TouchableOpacity
                            style={[styles.typeBtn, {
                                borderColor: notificationType === 'ORGANIZATION' ? colors.primary : colors.border,
                                backgroundColor: notificationType === 'ORGANIZATION' ? colors.surfaceVariant : colors.surface
                            }]}
                            onPress={() => setNotificationType('ORGANIZATION')}
                        >
                            <Text style={{ fontSize: 16 }}>🏢</Text>
                            <Text style={[styles.typeTxt, { color: notificationType === 'ORGANIZATION' ? colors.primary : colors.text }]}>Organization</Text>
                        </TouchableOpacity>
                    )}
                </View>

                {notificationType === 'RADIUS' && (
                    <View style={{ marginTop: 8 }}>
                        <Text style={{ color: colors.textSecondary, fontSize: 12, marginBottom: 8 }}>
                            Notify people within this radius of your GPS location:
                        </Text>
                        <View style={styles.radiusRow}>
                            {['1', '2', '5', '10'].map(r => (
                                <TouchableOpacity
                                    key={r}
                                    style={[styles.radiusChip, {
                                        borderColor: notifyRadius === r ? colors.primary : colors.border,
                                        backgroundColor: notifyRadius === r ? colors.primary : colors.surface
                                    }]}
                                    onPress={() => setNotifyRadius(r)}
                                >
                                    <Text style={{ color: notifyRadius === r ? '#FFFFFF' : colors.text, fontWeight: '600', fontSize: 13 }}>
                                        {r} km
                                    </Text>
                                </TouchableOpacity>
                            ))}
                        </View>
                    </View>
                )}

                {notificationType === 'COMMUNITY' && (
                    <View style={{ marginTop: 8 }}>
                        <Text style={{ color: colors.textSecondary, fontSize: 12, marginBottom: 8 }}>
                            Select community to notify:
                        </Text>
                        {comms.map(c => (
                            <TouchableOpacity
                                key={c.id}
                                style={[styles.selectItem, {
                                    borderColor: selectedCommunity?.id === c.id ? colors.primary : colors.border,
                                    backgroundColor: selectedCommunity?.id === c.id ? colors.surfaceVariant : colors.surface
                                }]}
                                onPress={() => setSelectedCommunity(c)}
                            >
                                <Text style={{ fontSize: 14 }}>👥</Text>
                                <Text style={[styles.selectItemText, { color: selectedCommunity?.id === c.id ? colors.primary : colors.text }]}>
                                    {c.name}
                                </Text>
                                {selectedCommunity?.id === c.id && <Text style={{ color: colors.primary }}>✓</Text>}
                            </TouchableOpacity>
                        ))}
                    </View>
                )}

                {notificationType === 'ORGANIZATION' && (
                    <View style={{ marginTop: 8 }}>
                        <Text style={{ color: colors.textSecondary, fontSize: 12, marginBottom: 8 }}>
                            Select organization to notify:
                        </Text>
                        {orgs.map(o => (
                            <TouchableOpacity
                                key={o.id}
                                style={[styles.selectItem, {
                                    borderColor: selectedOrg?.id === o.id ? colors.primary : colors.border,
                                    backgroundColor: selectedOrg?.id === o.id ? colors.surfaceVariant : colors.surface
                                }]}
                                onPress={() => setSelectedOrg(o)}
                            >
                                <Text style={{ fontSize: 14 }}>🏢</Text>
                                <Text style={[styles.selectItemText, { color: selectedOrg?.id === o.id ? colors.primary : colors.text }]}>
                                    {o.name}
                                </Text>
                                {selectedOrg?.id === o.id && <Text style={{ color: colors.primary }}>✓</Text>}
                            </TouchableOpacity>
                        ))}
                    </View>
                )}
            </View>

            {aiFeedback && (
                <View style={styles.aiBanner}>
                    <Text style={styles.aiBannerTitle}>⚠️ AI Review: Please fix the following</Text>
                    {aiFeedback.issues.map((issue, i) => (
                        <Text key={i} style={styles.aiIssue}>• {issue}</Text>
                    ))}
                    {aiFeedback.suggestions.length > 0 && (
                        <>
                            <Text style={styles.aiSuggestTitle}>💡 Suggestions:</Text>
                            {aiFeedback.suggestions.map((s, i) => (
                                <Text key={i} style={styles.aiSuggest}>• {s}</Text>
                            ))}
                        </>
                    )}
                </View>
            )}

            <Button
                title={aiLoading ? 'Searching...' : 'Find Item / Publish Lost Alert'}
                onPress={handleSearch}
                loading={aiLoading}
                style={{ marginTop: 12 }}
            />
        </View>
    );

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={isDesktopWeb ? ['bottom'] : ['top']}>
            {isDesktopWeb ? (
                <DesktopNavbar activeRoute="post" />
            ) : (
                <View style={[styles.mobileTopBar, { backgroundColor: colors.background }]}>
                    <TouchableOpacity
                        style={[styles.circleBtn, { backgroundColor: colors.surface }]}
                        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
                    >
                        <ArrowLeft size={20} color={colors.text} />
                    </TouchableOpacity>
                    <Text style={[styles.mobileHeaderTitle, { color: colors.text }]}>Post Report</Text>
                    <View style={{ width: 40 }} />
                </View>
            )}

            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={{ flex: 1 }}
                keyboardVerticalOffset={0}
            >
                <ScrollView
                    contentContainerStyle={[
                        styles.content,
                        isDesktopWeb && styles.desktopContent,
                        !isDesktopWeb && { paddingBottom: 112 },
                    ]}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                >
                    {/* Header + Segmented Lost / Found Mode Toggle */}
                    <View style={isDesktopWeb ? styles.desktopHeaderRow : styles.mobileHeaderBlock}>
                        <View style={isDesktopWeb ? { flex: 1 } : undefined}>
                            <Text style={[styles.heading, { color: colors.text }]}>Create a Lost Report</Text>
                            <Text style={[styles.subHeader, { color: colors.textSecondary }]}>
                                We'll check matching found items first or file a nearby alert automatically.
                            </Text>
                        </View>

                        <View style={[styles.modeTogglePill, { backgroundColor: colors.surfaceContainer }]}>
                            <TouchableOpacity
                                style={[styles.modeToggleBtn, { backgroundColor: colors.surface }]}
                                activeOpacity={0.9}
                            >
                                <Text style={[styles.modeToggleText, { color: colors.text }]}>I Lost Something</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={styles.modeToggleBtn}
                                activeOpacity={0.85}
                                onPress={() => router.replace('/founder/report' as never)}
                            >
                                <Text style={[styles.modeToggleText, { color: colors.textSecondary }]}>I Found Something</Text>
                            </TouchableOpacity>
                        </View>
                    </View>

                    {isDesktopWeb ? (
                        <View style={styles.desktopSplit}>
                            <View style={{ flex: 5 }}>{LeftCategoryAndPhoto}</View>
                            <View style={{ flex: 7 }}>{RightDetailsForm}</View>
                        </View>
                    ) : (
                        <View style={styles.form}>
                            {LeftCategoryAndPhoto}
                            {RightDetailsForm}
                        </View>
                    )}

                    {/* All Reported Found Items Section (with all Categories) */}
                    <View style={[styles.stitchCard, { backgroundColor: colors.surface, borderColor: colors.border, marginTop: 8 }]}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                            <View style={{ flex: 1 }}>
                                <Text style={[styles.sectionTitle, { color: colors.text, fontSize: 16 }]}>
                                    All Reported Found Items ({reportedBrowseItems.length})
                                </Text>
                                <Text style={[styles.sectionDesc, { color: colors.textSecondary }]}>
                                    Browse items reported as found by others across all categories
                                </Text>
                            </View>
                            <PackageCheck size={20} color={colors.primary} />
                        </View>

                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 12 }}>
                            {BROWSE_CATEGORIES.map((cat) => {
                                const active = browseCategory === cat;
                                return (
                                    <TouchableOpacity
                                        key={cat}
                                        style={{
                                            paddingHorizontal: 12,
                                            paddingVertical: 7,
                                            borderRadius: 9999,
                                            borderWidth: 1,
                                            borderColor: active ? colors.primary : colors.border,
                                            backgroundColor: active ? colors.primary : colors.surfaceLow,
                                        }}
                                        onPress={() => setBrowseCategory(cat)}
                                    >
                                        <Text style={{ color: active ? '#FFFFFF' : colors.text, fontSize: 12, fontWeight: '600' }}>
                                            {cat}
                                        </Text>
                                    </TouchableOpacity>
                                );
                            })}
                        </ScrollView>

                        {loadingReported ? (
                            <View style={{ paddingVertical: 24, alignItems: 'center' }}>
                                <ActivityIndicator size="small" color={colors.primary} />
                            </View>
                        ) : reportedBrowseItems.length === 0 ? (
                            <Text style={{ color: colors.textSecondary, fontSize: 13, paddingVertical: 12 }}>
                                No reported found items in {browseCategory === 'All' ? 'any category' : browseCategory} yet.
                            </Text>
                        ) : (
                            <View style={{ gap: 10 }}>
                                {reportedBrowseItems.map((item) => (
                                    <TouchableOpacity
                                        key={item.id}
                                        activeOpacity={0.88}
                                        onPress={() => router.push(`/victim/claim/${item.id}` as never)}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 12,
                                            padding: 12,
                                            borderRadius: 14,
                                            borderWidth: 1,
                                            borderColor: colors.border,
                                            backgroundColor: colors.surfaceLow,
                                        }}
                                    >
                                        <View
                                            style={{
                                                width: 48,
                                                height: 48,
                                                borderRadius: 12,
                                                backgroundColor: colors.surfaceContainer,
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                            }}
                                        >
                                            <Lock size={17} color={colors.textSecondary} />
                                        </View>
                                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                            <Text style={{ color: colors.text, fontSize: 14.5, fontWeight: '700' }} numberOfLines={1}>
                                                {item.name}
                                            </Text>
                                            <Text style={{ color: colors.primary, fontSize: 11.5, fontWeight: '600' }} numberOfLines={1}>
                                                {item.category || 'Other'}
                                            </Text>
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                                <MapPin size={12} color={colors.textSecondary} />
                                                <Text style={{ color: colors.textSecondary, fontSize: 12, flex: 1 }} numberOfLines={1}>
                                                    {item.location}
                                                </Text>
                                            </View>
                                        </View>
                                        <View style={{ backgroundColor: colors.primary, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 9999 }}>
                                            <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>Claim</Text>
                                        </View>
                                    </TouchableOpacity>
                                ))}
                            </View>
                        )}
                    </View>
                </ScrollView>
            </KeyboardAvoidingView>

            <ComplaintAdModal
                visible={adModalVisible}
                submitting={autoFiling}
                subtitle="No matching found items yet — filing your lost-item complaint right after this short sponsored ad."
                onAdCompleted={completeAutoComplaint}
                onCancel={() => { if (!autoFiling) setAdModalVisible(false); }}
            />

            <FloatingDock activeTab="post" />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    mobileTopBar: {
        paddingHorizontal: 16,
        paddingVertical: 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    circleBtn: {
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
    },
    mobileHeaderTitle: {
        fontSize: 18,
        fontWeight: '700',
    },
    content: { paddingHorizontal: 16, paddingTop: 6, gap: 16 },
    desktopContent: {
        maxWidth: 1040,
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: 24,
        paddingTop: 24,
        paddingBottom: 48,
    },
    desktopHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 20,
    },
    mobileHeaderBlock: {
        gap: 12,
    },
    heading: { fontSize: 24, fontWeight: '700', letterSpacing: -0.3 },
    subHeader: { fontSize: 12.5, marginTop: 2, lineHeight: 18 },
    modeTogglePill: {
        borderRadius: 9999,
        padding: 4,
        flexDirection: 'row',
        gap: 4,
    },
    modeToggleBtn: {
        flex: 1,
        borderRadius: 9999,
        paddingVertical: 8,
        paddingHorizontal: 12,
        alignItems: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 6,
    },
    modeToggleText: {
        fontSize: 12.5,
        fontWeight: '700',
    },
    desktopSplit: {
        flexDirection: 'row',
        gap: 24,
        alignItems: 'flex-start',
    },
    form: { gap: 16 },
    stitchCard: {
        borderRadius: 20,
        borderWidth: 1,
        padding: 18,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.06,
        shadowRadius: 20,
        elevation: 2,
    },
    trustCard: {
        borderRadius: 20,
        padding: 16,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
    },
    trustIconCircle: {
        width: 38,
        height: 38,
        borderRadius: 19,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 6,
    },
    trustTitle: {
        fontSize: 14.5,
        fontWeight: '700',
    },
    trustSub: {
        fontSize: 12.5,
        lineHeight: 18,
        marginTop: 2,
    },
    twoColRow: {
        flexDirection: 'row',
        gap: 12,
    },
    subPanel: {
        padding: 14,
        borderRadius: 16,
        borderWidth: 1,
        marginTop: 4,
        gap: 10,
    },
    bountyPresetsRow: {
        flexDirection: 'row',
        gap: 8,
    },
    bountyPresetPill: {
        flex: 1,
        borderRadius: 9999,
        paddingVertical: 8,
        alignItems: 'center',
    },
    sectionHeader: { flexDirection: 'row', alignItems: 'flex-start' },
    sectionTitle: { fontSize: 14.5, fontWeight: '700' },
    sectionDesc: { fontSize: 12, marginTop: 2, lineHeight: 16 },
    previewBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 10,
        borderRadius: 12,
        borderWidth: 1,
    },
    typeRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    typeBtn: {
        flex: 1,
        minWidth: 80,
        alignItems: 'center',
        padding: 10,
        borderRadius: 12,
        borderWidth: 1.5,
        gap: 4,
    },
    typeTxt: { fontSize: 12, fontWeight: '600', textAlign: 'center' },
    radiusRow: { flexDirection: 'row', gap: 8 },
    radiusChip: {
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 9999,
        borderWidth: 1.5,
    },
    selectItem: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 12,
        borderRadius: 12,
        borderWidth: 1.5,
        marginBottom: 8,
        gap: 10,
    },
    selectItemText: { flex: 1, fontSize: 14, fontWeight: '500' },
    aiBanner: {
        backgroundColor: '#FFF3CD',
        borderColor: '#F59E0B',
        borderWidth: 1,
        borderRadius: 14,
        padding: 16,
        marginTop: 8,
        gap: 6,
    },
    aiBannerTitle: { fontWeight: '700', color: '#92400E', fontSize: 14, marginBottom: 4 },
    aiIssue: { color: '#B45309', fontSize: 13, lineHeight: 20 },
    aiSuggestTitle: { fontWeight: '600', color: '#065F46', fontSize: 13, marginTop: 8 },
    aiSuggest: { color: '#047857', fontSize: 13, lineHeight: 20 },
});
