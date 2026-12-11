import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useState, useEffect, useCallback } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../../components/Button';
import CategoryPicker from '../../components/CategoryPicker';
import DatePicker from '../../components/DatePicker';
import TimePicker from '../../components/TimePicker';
import CustomImagePicker from '../../components/ImagePicker';
import ContactPhoneCard from '../../components/ContactPhoneCard';
import ComplaintAdModal from '../../components/ComplaintAdModal';
import Input from '../../components/Input';
import LocationPicker from '../../components/LocationPicker';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { API_URL } from '../../constants/api';
import { addComplaint, aiSearchItems } from '../../store';
import { combineDateAndTime } from '../../utils/dateTimeHelpers';
import { setPrefetchedSearchResults } from '../../utils/searchCache';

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

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={{ flex: 1 }}
                keyboardVerticalOffset={0}
            >
                <ScrollView
                    contentContainerStyle={styles.content}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                >
                    <Text style={[styles.heading, { color: colors.text }]}>Find Lost Item</Text>
                    <Text style={[styles.subHeader, { color: colors.textSecondary }]}>Search for items that have been reported found.</Text>

                    <View style={styles.form}>
                        <Input
                            label="What did you lose? *"
                            placeholder="e.g. Keys, Wallet, Phone"
                            value={form.name}
                            onChangeText={(text) => {
                                setForm({ ...form, name: text });
                                if (errors.name) setErrors({ ...errors, name: '' });
                            }}
                            error={errors.name}
                        />

                        <CategoryPicker
                            label="Category"
                            value={form.category}
                            onChange={(category) => setForm({ ...form, category })}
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

                        <DatePicker
                            label="When did you lose it?"
                            value={date}
                            onChange={setDate}
                        />

                        <TimePicker
                            label="Time Lost (Optional)"
                            value={lostTime}
                            onChange={setLostTime}
                        />

                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 4 }}>
                            <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, flex: 1 }}>Description</Text>
                            <TouchableOpacity
                                onPress={handleAutoGenerate}
                                disabled={isGeneratingDesc}
                                style={{ backgroundColor: colors.primary + '20', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 6 }}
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

                        <CustomImagePicker
                            label="Upload Photos (Optional)"
                            onImagesSelected={(uris) => setForm({ ...form, imageUris: uris })}
                            initialImages={form.imageUris}
                        />

                        {/* ── Cash Prize Section ── */}
                        <View style={[styles.sectionCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            <View style={styles.sectionHeader}>
                                <Text style={{ fontSize: 20 }}>💰</Text>
                                <View style={{ marginLeft: 10, flex: 1 }}>
                                    <Text style={[styles.sectionTitle, { color: colors.text }]}>Cash Prize (Optional)</Text>
                                    <Text style={[styles.sectionDesc, { color: colors.textSecondary }]}>
                                        Announce a reward to encourage finders to return your item
                                    </Text>
                                </View>
                            </View>
                            <Input
                                placeholder="e.g. ₹500, ₹1000 reward..."
                                value={cashPrize}
                                onChangeText={setCashPrize}
                            />
                            {cashPrize.trim() !== '' && (
                                <View style={[styles.previewBadge, { backgroundColor: '#16a34a18', borderColor: '#16a34a' }]}>
                                    <Text style={{ fontSize: 14 }}>💰</Text>
                                    <Text style={{ color: '#16a34a', fontWeight: '700', marginLeft: 6, fontSize: 13 }}>
                                        Reward shown on item card: {cashPrize}
                                    </Text>
                                </View>
                            )}
                        </View>

                        {/* ── Notification Target Section ── */}
                        <View style={[styles.sectionCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            <View style={styles.sectionHeader}>
                                <Text style={{ fontSize: 20 }}>📢</Text>
                                <View style={{ marginLeft: 10, flex: 1 }}>
                                    <Text style={[styles.sectionTitle, { color: colors.text }]}>Who to Notify</Text>
                                    <Text style={[styles.sectionDesc, { color: colors.textSecondary }]}>
                                        Choose who gets alerted about your lost item
                                    </Text>
                                </View>
                            </View>

                            {/* Type buttons */}
                            <View style={styles.typeRow}>
                                <TouchableOpacity
                                    style={[styles.typeBtn, {
                                        borderColor: notificationType === 'RADIUS' ? colors.primary : colors.border,
                                        backgroundColor: notificationType === 'RADIUS' ? colors.primary + '18' : 'transparent'
                                    }]}
                                    onPress={() => setNotificationType('RADIUS')}
                                >
                                    <Text style={{ fontSize: 18 }}>📍</Text>
                                    <Text style={[styles.typeTxt, { color: notificationType === 'RADIUS' ? colors.primary : colors.text }]}>Nearby</Text>
                                </TouchableOpacity>

                                {comms.length > 0 && (
                                    <TouchableOpacity
                                        style={[styles.typeBtn, {
                                            borderColor: notificationType === 'COMMUNITY' ? colors.primary : colors.border,
                                            backgroundColor: notificationType === 'COMMUNITY' ? colors.primary + '18' : 'transparent'
                                        }]}
                                        onPress={() => setNotificationType('COMMUNITY')}
                                    >
                                        <Text style={{ fontSize: 18 }}>👥</Text>
                                        <Text style={[styles.typeTxt, { color: notificationType === 'COMMUNITY' ? colors.primary : colors.text }]}>Community</Text>
                                    </TouchableOpacity>
                                )}

                                {orgs.length > 0 && (
                                    <TouchableOpacity
                                        style={[styles.typeBtn, {
                                            borderColor: notificationType === 'ORGANIZATION' ? colors.primary : colors.border,
                                            backgroundColor: notificationType === 'ORGANIZATION' ? colors.primary + '18' : 'transparent'
                                        }]}
                                        onPress={() => setNotificationType('ORGANIZATION')}
                                    >
                                        <Text style={{ fontSize: 18 }}>🏢</Text>
                                        <Text style={[styles.typeTxt, { color: notificationType === 'ORGANIZATION' ? colors.primary : colors.text }]}>Organization</Text>
                                    </TouchableOpacity>
                                )}
                            </View>

                            {/* Radius chips */}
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
                                                    backgroundColor: notifyRadius === r ? colors.primary : 'transparent'
                                                }]}
                                                onPress={() => setNotifyRadius(r)}
                                            >
                                                <Text style={{ color: notifyRadius === r ? 'white' : colors.text, fontWeight: '600', fontSize: 13 }}>
                                                    {r} km
                                                </Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                </View>
                            )}

                            {/* Community selector */}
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
                                                backgroundColor: selectedCommunity?.id === c.id ? colors.primary + '15' : colors.background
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

                            {/* Organization selector */}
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
                                                backgroundColor: selectedOrg?.id === o.id ? colors.primary + '15' : colors.background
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

                        {/* AI Feedback Banner */}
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
                            title={aiLoading ? 'Searching...' : 'Find Item'}
                            onPress={handleSearch}
                            loading={aiLoading}
                            style={{ marginTop: 24 }}
                        />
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
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    content: { padding: 24, paddingBottom: 100 },
    heading: { fontSize: 28, fontWeight: '700', marginBottom: 8 },
    subHeader: { fontSize: 16, marginBottom: 32, lineHeight: 24 },
    form: { gap: 8 },

    // Section cards
    sectionCard: {
        padding: 16,
        borderRadius: 14,
        borderWidth: 1,
        marginTop: 8,
        gap: 10,
    },
    sectionHeader: { flexDirection: 'row', alignItems: 'flex-start' },
    sectionTitle: { fontSize: 15, fontWeight: '700' },
    sectionDesc: { fontSize: 12, marginTop: 2, lineHeight: 16 },
    previewBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 10,
        borderRadius: 8,
        borderWidth: 1,
    },

    // Notification type
    typeRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
    typeBtn: {
        flex: 1,
        minWidth: 80,
        alignItems: 'center',
        padding: 10,
        borderRadius: 10,
        borderWidth: 1.5,
        gap: 4,
    },
    typeTxt: { fontSize: 12, fontWeight: '600', textAlign: 'center' },

    // Radius
    radiusRow: { flexDirection: 'row', gap: 8 },
    radiusChip: {
        paddingHorizontal: 16,
        paddingVertical: 8,
        borderRadius: 20,
        borderWidth: 1.5,
    },

    // Community / Org selector
    selectItem: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 12,
        borderRadius: 10,
        borderWidth: 1.5,
        marginBottom: 8,
        gap: 10,
    },
    selectItemText: { flex: 1, fontSize: 14, fontWeight: '500' },

    // AI banner
    aiBanner: {
        backgroundColor: '#FFF3CD',
        borderColor: '#F59E0B',
        borderWidth: 1,
        borderRadius: 12,
        padding: 16,
        marginTop: 16,
        gap: 6,
    },
    aiBannerTitle: { fontWeight: '700', color: '#92400E', fontSize: 14, marginBottom: 4 },
    aiIssue: { color: '#B45309', fontSize: 13, lineHeight: 20 },
    aiSuggestTitle: { fontWeight: '600', color: '#065F46', fontSize: 13, marginTop: 8 },
    aiSuggest: { color: '#047857', fontSize: 13, lineHeight: 20 },
});
