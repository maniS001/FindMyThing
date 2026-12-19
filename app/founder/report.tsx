import { useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useState, useEffect } from 'react';
import * as Location from 'expo-location';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View, ActivityIndicator, Modal, FlatList, Linking, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../../components/Button';
import CategoryPicker from '../../components/CategoryPicker';
import DesktopNavbar from '../../components/DesktopNavbar';
import FloatingDock from '../../components/FloatingDock';
import LocationPicker from '../../components/LocationPicker';
import DatePicker from '../../components/DatePicker';
import CustomImagePicker from '../../components/ImagePicker';
import Input from '../../components/Input';
import { API_URL } from '../../constants/api';
import { ArrowLeft, ShieldCheck, X } from 'lucide-react-native';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { addItem } from '../../store';
import { showAlert } from '../../utils/alert';

export default function ReportFoundItem() {
    const router = useRouter();
    const { colors } = useTheme();
    const { user, token } = useAuth();
    const [loading, setLoading] = useState(false);
    const [aiLoading, setAiLoading] = useState(false);
    const [isGeneratingDesc, setIsGeneratingDesc] = useState(false);
    const [isSuggestingQuestions, setIsSuggestingQuestions] = useState(false);
    const [descError, setDescError] = useState<string | null>('');
    const [matchModalVisible, setMatchModalVisible] = useState(false);
    const [matchedComplaints, setMatchedComplaints] = useState<any[]>([]);
    const [submitFinalLoading, setSubmitFinalLoading] = useState(false);

    const [comms, setComms] = useState<any[]>([]);
    const [orgs, setOrgs] = useState<any[]>([]);
    const [notificationType, setNotificationType] = useState<'RADIUS' | 'COMMUNITY' | 'ORGANIZATION'>('RADIUS');
    const [notifyRadius, setNotifyRadius] = useState('1');
    const [targetCommunityId, setTargetCommunityId] = useState('');
    const [targetOrganizationId, setTargetOrganizationId] = useState('');

    useEffect(() => {
        if (token) {
            fetch(`${API_URL}/users/me/communities`, { headers: { Authorization: `Bearer ${token}` }})
                .then(async r => {
                    if (!r.ok) throw new Error('Failed to fetch communities');
                    const text = await r.text();
                    try { return JSON.parse(text); } catch (e) { throw new Error('Invalid JSON'); }
                })
                .then(setComms)
                .catch(e => console.log('Communities fetch error:', e.message));

            fetch(`${API_URL}/users/me/orgs`, { headers: { Authorization: `Bearer ${token}` }})
                .then(async r => {
                    if (!r.ok) throw new Error('Failed to fetch orgs');
                    const text = await r.text();
                    try { return JSON.parse(text); } catch (e) { throw new Error('Invalid JSON'); }
                })
                .then(setOrgs)
                .catch(e => console.log('Orgs fetch error:', e.message));
        }
        if (token) {
            AsyncStorage.getItem('pendingFounderReportDraft').then((raw) => {
                if (!raw) return;
                try {
                    const draft = JSON.parse(raw);
                    if (draft?.form) setForm(draft.form);
                    if (draft?.date) setDate(new Date(draft.date));
                    if (draft?.locationCoords) setLocationCoords(draft.locationCoords);
                    if (draft?.notificationType) setNotificationType(draft.notificationType);
                    if (draft?.notifyRadius) setNotifyRadius(draft.notifyRadius);
                    if (draft?.targetCommunityId) setTargetCommunityId(draft.targetCommunityId);
                    if (draft?.targetOrganizationId) setTargetOrganizationId(draft.targetOrganizationId);
                    AsyncStorage.removeItem('pendingFounderReportDraft').catch(() => {});
                } catch {}
            }).catch(() => {});
        }
    }, [user, token]);

    const [form, setForm] = useState({
        name: '',
        category: '',
        location: '',
        description: '',
        questions: [{ question: '', answer: '' }],
                imageUris: [] as string[],
    });
    const [date, setDate] = useState(new Date());
    const [pickerVisible, setPickerVisible] = useState(false);
    const [locationCoords, setLocationCoords] = useState<{lat: number, lon: number} | null>(null);

    const handleAddQuestion = () => {
        setForm({
            ...form,
            questions: [...form.questions, { question: '', answer: '' }]
        });
    };

    const handleRemoveQuestion = (index: number) => {
        const newQuestions = [...form.questions];
        newQuestions.splice(index, 1);
        setForm({ ...form, questions: newQuestions });
    };

    const handleQuestionChange = (text: string, index: number, field: 'question' | 'answer') => {
        const newQuestions = [...form.questions];
        newQuestions[index][field] = text;
        setForm({ ...form, questions: newQuestions });
    };

    const saveFounderDraftForLogin = async (hintMsg: string) => {
        await AsyncStorage.setItem('pendingFounderReportDraft', JSON.stringify({
            form,
            date: date.toISOString(),
            locationCoords,
            notificationType,
            notifyRadius,
            targetCommunityId,
            targetOrganizationId,
        })).catch(() => {});
        router.push({
            pathname: '/auth/login',
            params: { redirect: '/founder/report', hint: hintMsg },
        } as never);
    };

    // AI validate description when user finishes typing (authenticated only)
    const handleDescriptionBlur = async () => {
        if (!token || !user) return;
        if (!form.description.trim() || form.description.trim().length < 10) return;
        try {
            const res = await fetch(`${API_URL}/ai/validate-founder-report`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ ...form, date: date.toISOString().split('T')[0] }),
            });
            const data = await res.json();
            if (!data.valid) {
                setDescError(`⚠️ ${data.reason}`);
            } else {
                setDescError('');
            }
        } catch {
            // AI unavailable — allow
        }
    };

    const handleAutoGenerate = async () => {
        if (!token || !user) {
            await saveFounderDraftForLogin('Sign in to use AI description generator.');
            return;
        }
        if (!form.name || !form.category || !form.location) {
            showAlert('Missing Information', 'Please fill Item Name, Category, and Location first.');
            return;
        }
        setDescError('');
        setIsGeneratingDesc(true);
        try {
            const res = await fetch(`${API_URL}/ai/generate-description`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ 
                    name: form.name, category: form.category, 
                    location: form.location, date: date.toISOString().split('T')[0],
                    role: 'founder'
                }),
            });
            const data = await res.json();
            if (data.description) {
                setForm(prev => ({ ...prev, description: data.description }));
            }
        } catch {
            showAlert('Error', 'Failed to auto-generate description.');
        } finally {
            setIsGeneratingDesc(false);
        }
    };

    const handleSuggestQuestions = async () => {
        if (!token || !user) {
            await saveFounderDraftForLogin('Sign in to use AI question suggestions.');
            return;
        }
        if (!form.name.trim()) {
            showAlert('Missing Item Name', 'Please enter the Item Name first so AI can suggest strong verification questions.');
            return;
        }
        setIsSuggestingQuestions(true);
        try {
            const res = await fetch(`${API_URL}/ai/suggest-questions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    name: form.name,
                    category: form.category,
                    description: form.description,
                }),
            });
            const data = await res.json();
            const suggested: string[] = Array.isArray(data?.questions) ? data.questions.filter(Boolean) : [];
            if (suggested.length === 0) {
                showAlert('No Suggestions', 'Could not generate security question suggestions right now.');
                return;
            }
            setForm(prev => {
                const filled = prev.questions.filter(q => q.question.trim() || q.answer.trim());
                const existingPrompts = new Set(filled.map(q => q.question.trim().toLowerCase()));
                const additions = suggested
                    .filter(q => !existingPrompts.has(String(q).trim().toLowerCase()))
                    .map(q => ({ question: String(q).trim(), answer: '' }));
                const combined = [...filled, ...additions].slice(0, 5);
                return {
                    ...prev,
                    questions: combined.length > 0 ? combined : prev.questions,
                };
            });
        } catch {
            showAlert('Error', 'Failed to suggest security questions.');
        } finally {
            setIsSuggestingQuestions(false);
        }
    };

    const handleSubmit = async () => {
        if (!token || !user) {
            await AsyncStorage.setItem('pendingFounderReportDraft', JSON.stringify({
                form,
                date: date.toISOString(),
                locationCoords,
                notificationType,
                notifyRadius,
                targetCommunityId,
                targetOrganizationId,
            })).catch(() => {});
            router.push({
                pathname: '/auth/login',
                params: {
                    redirect: '/founder/report',
                    hint: 'Sign in to submit your found item report.',
                },
            } as never);
            return;
        }
        const areQuestionsValid = form.questions.every(q => q.question.trim() && q.answer.trim());

        if (!form.name || !form.location || !areQuestionsValid ) {
            showAlert('Missing Information', 'Please fill in all required fields, including all security questions and answers.');
            return;
        }

        // Re-validate entire report on submit for safety
        setAiLoading(true);
        setDescError(''); // Clear old errors so it can be re-evaluated
        try {
            const res = await fetch(`${API_URL}/ai/validate-founder-report`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ ...form, date: date.toISOString().split('T')[0] }),
            });
            const data = await res.json();
            if (!data.valid) {
                const errorMsg = `⚠️ ${data.reason}\n${(data.issues || []).join('\n')}`;
                setDescError(errorMsg);
                showAlert('Validation Error', data.reason || 'Please fix the issues in your report before submitting.');
                setAiLoading(false);
                return;
            }
        } catch {
            // AI unavailable — allow
        }
        
        // Check for matches
        try {
            const matchRes = await fetch(`${API_URL}/items/preview-matches`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                    name: form.name,
                    category: form.category,
                    location: form.location,
                    date: date.toISOString().split('T')[0],
                    description: form.description,
                })
            });
            if (matchRes.ok) {
                const matchData = await matchRes.json();
                if (matchData.matches && matchData.matches.length > 0) {
                    setMatchedComplaints(matchData.matches);
                    setMatchModalVisible(true);
                    setAiLoading(false);
                    return; // Stop here, wait for user to interact with modal
                }
            }
        } catch (e) {
            console.log("Match preview failed", e);
        }

        setAiLoading(false);
        submitFinalItem(false); // No matches, proceed normally
    };

    const submitFinalItem = async (skipNotifications: boolean) => {
        setSubmitFinalLoading(true);
        try {
            let loc = null;
            

            const { convertImagesToBase64 } = await import('../../utils/imageUtils');
            const base64Images = form.imageUris.length > 0
                ? await convertImagesToBase64(form.imageUris)
                : [];

            await addItem({
                name: form.name,
                category: form.category,
                location: form.location,
                date: date.toISOString().split('T')[0],
                description: form.description,
                                imageUris: base64Images,
                questions: form.questions,
                userId: user?.id,
                notifyRadius: notificationType === 'RADIUS' ? parseInt(notifyRadius) || 1 : undefined,
                targetCommunityId: notificationType === 'COMMUNITY' ? targetCommunityId || undefined : undefined,
                targetOrganizationId: notificationType === 'ORGANIZATION' ? targetOrganizationId || undefined : undefined,
                latitude: locationCoords?.lat,
                longitude: locationCoords?.lon,
                skipNotifications,
            });
            setMatchModalVisible(false);
            router.push({
                pathname: '/success',
                params: { type: 'report' }
            });
        } catch (error) {
            console.error('Submit error:', error);
            showAlert('Error', 'Failed to report item. Please try again.');
        } finally {
            setSubmitFinalLoading(false);
        }
    };

    const { width } = useWindowDimensions();
    const isDesktopWeb = Platform.OS === 'web' && width >= 960;

    const LeftCategoryAndPhoto = (
        <View style={{ gap: 16 }}>
            <View style={[styles.stitchCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <CategoryPicker
                    label="What category did you find?"
                    value={form.category}
                    onChange={(category) => setForm({ ...form, category })}
                />
            </View>

            <View style={[styles.stitchCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <CustomImagePicker
                    label="Item Photos"
                    onImagesSelected={(uris) => setForm({ ...form, imageUris: uris })}
                    initialImages={form.imageUris}
                />
            </View>

            <View style={[styles.trustCard, { backgroundColor: colors.surfaceVariant }]}>
                <View style={[styles.trustIconCircle, { backgroundColor: colors.surface }]}>
                    <ShieldCheck size={19} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                    <Text style={[styles.trustTitle, { color: colors.text }]}>Safe, Verified Handoffs</Text>
                    <Text style={[styles.trustSub, { color: colors.textSecondary }]}>
                        Found photos stay hidden until the true owner answers your security check questions.
                    </Text>
                </View>
            </View>
        </View>
    );

    const RightDetailsForm = (
        <View style={[styles.stitchCard, { backgroundColor: colors.surface, borderColor: colors.border, gap: 8 }]}>
            <Input
                label="Item Name"
                placeholder="e.g., Blue Car Keys"
                value={form.name}
                onChangeText={(text) => setForm({ ...form, name: text })}
            />

            <View style={isDesktopWeb ? styles.twoColRow : undefined}>
                <View style={isDesktopWeb ? { flex: 1 } : undefined}>
                    <LocationPicker
                        label="Location Found *"
                        value={form.location}
                        onChange={(location, coords) => {
                            setForm({ ...form, location });
                            setLocationCoords(coords ? { lat: coords.latitude, lon: coords.longitude } : null);
                        }}
                    />
                </View>
                <View style={isDesktopWeb ? { flex: 1 } : undefined}>
                    <DatePicker
                        label="Date Found"
                        value={date}
                        onChange={setDate}
                    />
                </View>
            </View>

            {/* Description with AI generation & validation */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 4 }}>
                <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text, flex: 1 }}>Description (Visible to public)</Text>
                <TouchableOpacity onPress={handleAutoGenerate} disabled={isGeneratingDesc} style={{ backgroundColor: colors.surfaceVariant, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 9999, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {isGeneratingDesc ? <ActivityIndicator size="small" color={colors.primary} /> : null}
                    <Text style={{ color: colors.primary, fontSize: 12, fontWeight: '600' }}>
                        {isGeneratingDesc ? 'Generating...' : '✨ Auto-Generate'}
                    </Text>
                </TouchableOpacity>
            </View>
            <Input
                placeholder="Brief description of the item (no phone numbers)..."
                multiline
                numberOfLines={5}
                style={{ height: 86, textAlignVertical: 'top' }}
                value={form.description}
                onChangeText={(text) => {
                    setForm({ ...form, description: text });
                    if (descError) setDescError('');
                }}
                onBlur={handleDescriptionBlur}
            />
            {!!descError && (
                <View style={styles.descErrorBox}>
                    <Text style={styles.descErrorText}>{descError}</Text>
                </View>
            )}

            <View style={[styles.divider, { backgroundColor: colors.border }]} />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <Text style={[styles.sectionTitle, { color: colors.text, marginBottom: 0, flex: 1 }]}>Ownership Verification Check</Text>
                <TouchableOpacity
                    onPress={handleSuggestQuestions}
                    disabled={isSuggestingQuestions}
                    style={{ backgroundColor: colors.surfaceVariant, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 9999, flexDirection: 'row', alignItems: 'center', gap: 6 }}
                >
                    {isSuggestingQuestions ? <ActivityIndicator size="small" color={colors.primary} /> : null}
                    <Text style={{ color: colors.primary, fontSize: 12, fontWeight: '600' }}>
                        {isSuggestingQuestions ? 'Suggesting...' : '✨ Suggest Questions'}
                    </Text>
                </TouchableOpacity>
            </View>
            <Text style={[styles.sectionDesc, { color: colors.textSecondary }]}>
                Add security questions only the true owner can answer to claim this item.
            </Text>

            {form.questions.map((q, index) => (
                <View key={index} style={[styles.subPanel, { backgroundColor: colors.surfaceLow, borderColor: colors.border }]}>
                    <View style={styles.questionHeader}>
                        <Text style={[styles.questionLabel, { color: colors.textSecondary }]}>
                            Question {index + 1}
                        </Text>
                        {form.questions.length > 1 && (
                            <TouchableOpacity onPress={() => handleRemoveQuestion(index)}>
                                <Text style={{ color: colors.error, fontWeight: '600' }}>Remove</Text>
                            </TouchableOpacity>
                        )}
                    </View>

                    <Input
                        label="Secret Question"
                        placeholder="e.g., What sticker or keychain is attached?"
                        value={q.question}
                        onChangeText={(text) => handleQuestionChange(text, index, 'question')}
                    />

                    <Input
                        label="Secret Answer"
                        placeholder="The correct answer"
                        secureTextEntry
                        value={q.answer}
                        onChangeText={(text) => handleQuestionChange(text, index, 'answer')}
                    />
                </View>
            ))}

            <Button
                title="+ Add Another Question"
                onPress={handleAddQuestion}
                variant="soft"
                style={{ marginBottom: 8 }}
            />

            <View style={[styles.subPanel, { backgroundColor: colors.surfaceLow, borderColor: colors.border }]}>
                <View style={styles.sectionHeader}>
                    <Text style={{ fontSize: 18 }}>📢</Text>
                    <View style={{ marginLeft: 10, flex: 1 }}>
                        <Text style={[styles.sectionTitle, { color: colors.text, marginBottom: 0 }]}>Who to Notify</Text>
                        <Text style={[styles.sectionDesc, { color: colors.textSecondary, marginBottom: 0 }]}>
                            Choose who gets an alert about this found item
                        </Text>
                    </View>
                </View>

                <View style={styles.notifyTypeRow}>
                    <TouchableOpacity
                        style={[styles.notifyTypeBtn, { borderColor: notificationType === 'RADIUS' ? colors.primary : colors.border, backgroundColor: notificationType === 'RADIUS' ? colors.surfaceVariant : colors.surface }]}
                        onPress={() => setNotificationType('RADIUS')}
                    >
                        <Text style={{ fontSize: 16 }}>📍</Text>
                        <Text style={[styles.notifyTypeTxt, { color: notificationType === 'RADIUS' ? colors.primary : colors.text }]}>Nearby</Text>
                    </TouchableOpacity>

                    {comms.length > 0 && (
                        <TouchableOpacity
                            style={[styles.notifyTypeBtn, { borderColor: notificationType === 'COMMUNITY' ? colors.primary : colors.border, backgroundColor: notificationType === 'COMMUNITY' ? colors.surfaceVariant : colors.surface }]}
                            onPress={() => setNotificationType('COMMUNITY')}
                        >
                            <Text style={{ fontSize: 16 }}>👥</Text>
                            <Text style={[styles.notifyTypeTxt, { color: notificationType === 'COMMUNITY' ? colors.primary : colors.text }]}>Community</Text>
                        </TouchableOpacity>
                    )}

                    {orgs.length > 0 && (
                        <TouchableOpacity
                            style={[styles.notifyTypeBtn, { borderColor: notificationType === 'ORGANIZATION' ? colors.primary : colors.border, backgroundColor: notificationType === 'ORGANIZATION' ? colors.surfaceVariant : colors.surface }]}
                            onPress={() => setNotificationType('ORGANIZATION')}
                        >
                            <Text style={{ fontSize: 16 }}>🏢</Text>
                            <Text style={[styles.notifyTypeTxt, { color: notificationType === 'ORGANIZATION' ? colors.primary : colors.text }]}>Organization</Text>
                        </TouchableOpacity>
                    )}
                </View>

                {notificationType === 'RADIUS' && (
                    <View style={{ marginTop: 4 }}>
                        <Text style={{ color: colors.textSecondary, fontSize: 12, marginBottom: 8 }}>
                            Notify people within this radius of the selected location:
                        </Text>
                        <Input
                            placeholder="Radius in km (e.g. 5)"
                            value={notifyRadius}
                            onChangeText={setNotifyRadius}
                            keyboardType="number-pad"
                        />
                    </View>
                )}

                {notificationType === 'COMMUNITY' && (
                    <View style={{ marginTop: 4 }}>
                        <Text style={{ color: colors.textSecondary, fontSize: 12, marginBottom: 8 }}>Select community to notify:</Text>
                        {comms.map(c => (
                            <TouchableOpacity
                                key={c.id}
                                style={[styles.selectItem, { borderColor: targetCommunityId === c.id ? colors.primary : colors.border, backgroundColor: targetCommunityId === c.id ? colors.surfaceVariant : colors.surface }]}
                                onPress={() => setTargetCommunityId(c.id)}
                            >
                                <Text style={[{ flex: 1, fontSize: 14, fontWeight: '500' }, { color: targetCommunityId === c.id ? colors.primary : colors.text }]}>{c.name}</Text>
                                {targetCommunityId === c.id && <Text style={{ color: colors.primary }}>✓</Text>}
                            </TouchableOpacity>
                        ))}
                    </View>
                )}

                {notificationType === 'ORGANIZATION' && (
                    <View style={{ marginTop: 4 }}>
                        <Text style={{ color: colors.textSecondary, fontSize: 12, marginBottom: 8 }}>Select organization to notify:</Text>
                        {orgs.map(o => (
                            <TouchableOpacity
                                key={o.id}
                                style={[styles.selectItem, { borderColor: targetOrganizationId === o.id ? colors.primary : colors.border, backgroundColor: targetOrganizationId === o.id ? colors.surfaceVariant : colors.surface }]}
                                onPress={() => setTargetOrganizationId(o.id)}
                            >
                                <Text style={[{ flex: 1, fontSize: 14, fontWeight: '500' }, { color: targetOrganizationId === o.id ? colors.primary : colors.text }]}>{o.name}</Text>
                                {targetOrganizationId === o.id && <Text style={{ color: colors.primary }}>✓</Text>}
                            </TouchableOpacity>
                        ))}
                    </View>
                )}
            </View>

            <View style={[styles.freeNoteBox, { backgroundColor: colors.secondaryContainer }]}>
                <Text style={{ color: colors.secondaryText, fontSize: 12.5, fontWeight: '600' }}>
                    Found reports are 100% free. Ownership check questions prevent false claims.
                </Text>
            </View>

            <Button
                title={aiLoading ? 'Verifying with AI...' : 'Publish Found Report'}
                onPress={handleSubmit}
                loading={loading || aiLoading}
                style={{ marginTop: 4 }}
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
                    <View style={isDesktopWeb ? styles.desktopHeaderRow : styles.mobileHeaderBlock}>
                        <View style={isDesktopWeb ? { flex: 1 } : undefined}>
                            <Text style={[styles.heading, { color: colors.text }]}>Report Found Item</Text>
                            <Text style={[styles.subHeader, { color: colors.textSecondary }]}>
                                Help the owner reclaim their belonging safely through verified checks.
                            </Text>
                        </View>

                        <View style={[styles.modeTogglePill, { backgroundColor: colors.surfaceContainer }]}>
                            <TouchableOpacity
                                style={styles.modeToggleBtn}
                                activeOpacity={0.85}
                                onPress={() => router.replace('/victim/search' as never)}
                            >
                                <Text style={[styles.modeToggleText, { color: colors.textSecondary }]}>I Lost Something</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={[styles.modeToggleBtn, { backgroundColor: colors.surface }]}
                                activeOpacity={0.9}
                            >
                                <Text style={[styles.modeToggleText, { color: colors.text }]}>I Found Something</Text>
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
                </ScrollView>
            </KeyboardAvoidingView>

            {/* Match Modal */}
            <Modal visible={matchModalVisible} transparent animationType="slide">
                <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.5)', justifyContent: 'flex-end' }}>
                    <View style={{ backgroundColor: colors.surface, padding: 20, borderTopLeftRadius: 24, borderTopRightRadius: 24, maxHeight: '80%', width: '100%', maxWidth: 600, alignSelf: 'center' }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                            <Text style={{ color: colors.text, fontSize: 20, fontWeight: 'bold' }}>Potential Matches Found!</Text>
                            <TouchableOpacity onPress={() => setMatchModalVisible(false)}>
                                <X size={24} color={colors.textSecondary} />
                            </TouchableOpacity>
                        </View>
                        <Text style={{ color: colors.textSecondary, marginBottom: 16 }}>
                            We found similar items reported as lost. You can contact them directly or notify all of them and submit your report.
                        </Text>

                        <FlatList
                            data={matchedComplaints}
                            keyExtractor={(item) => item.complaintId}
                            renderItem={({ item }) => {
                                const c = item.complaint;
                                return (
                                    <TouchableOpacity
                                        style={{ backgroundColor: colors.background, padding: 16, borderRadius: 14, marginBottom: 12, borderWidth: 1, borderColor: colors.border }}
                                        activeOpacity={0.7}
                                        onPress={() => {
                                            setMatchModalVisible(false);
                                            router.push({
                                                pathname: '/founder/complaint-detail',
                                                params: { id: item.complaintId }
                                            });
                                        }}
                                    >
                                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                            <View style={{ flex: 1 }}>
                                                <Text style={{ color: colors.text, fontSize: 16, fontWeight: '600' }}>{c.name}</Text>
                                                <Text style={{ color: colors.textSecondary, fontSize: 14, marginTop: 4 }}>📍 {c.location}</Text>
                                                <Text style={{ color: colors.textSecondary, fontSize: 14, marginTop: 2 }}>📅 {new Date(c.date).toLocaleDateString()}</Text>
                                            </View>
                                        </View>
                                    </TouchableOpacity>
                                );
                            }}
                            style={{ maxHeight: 300 }}
                        />

                        <TouchableOpacity
                            style={{ padding: 16, borderRadius: 9999, alignItems: 'center', backgroundColor: colors.primary, marginTop: 16 }}
                            onPress={() => submitFinalItem(false)}
                            disabled={submitFinalLoading}
                        >
                            <Text style={{ color: 'white', fontSize: 16, fontWeight: '600' }}>{submitFinalLoading ? 'Submitting...' : 'Notify All & Submit Report'}</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </Modal>

            <FloatingDock activeTab="post" />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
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
    content: {
        paddingHorizontal: 16,
        paddingTop: 6,
        gap: 16,
    },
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
    heading: {
        fontSize: 24,
        fontWeight: '700',
        letterSpacing: -0.3,
    },
    subHeader: {
        fontSize: 14,
        marginTop: 2,
        lineHeight: 20,
    },
    modeTogglePill: {
        borderRadius: 9999,
        padding: 4,
        flexDirection: 'row',
        gap: 4,
    },
    modeToggleBtn: {
        flex: 1,
        borderRadius: 9999,
        paddingVertical: 9,
        paddingHorizontal: 14,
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
    form: {
        gap: 16,
    },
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
        fontSize: 13.5,
        fontWeight: '700',
    },
    trustSub: {
        fontSize: 11.5,
        lineHeight: 17,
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
        marginBottom: 8,
        gap: 8,
    },
    freeNoteBox: {
        borderRadius: 14,
        paddingHorizontal: 14,
        paddingVertical: 10,
    },
    divider: {
        height: 1,
        marginVertical: 14,
    },
    sectionTitle: {
        fontSize: 14,
        fontWeight: '700',
        marginBottom: 4,
    },
    sectionDesc: {
        fontSize: 11.5,
        marginBottom: 10,
    },
    questionHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 4,
    },
    questionLabel: {
        fontSize: 13,
        fontWeight: '600',
    },
    descErrorBox: {
        backgroundColor: '#FEE2E2',
        borderColor: '#FCA5A5',
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        marginTop: 4,
    },
    descErrorText: {
        color: '#B91C1C',
        fontSize: 13,
        lineHeight: 20,
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 8,
    },
    notifyTypeRow: {
        flexDirection: 'row',
        gap: 8,
        marginBottom: 8,
    },
    notifyTypeBtn: {
        flex: 1,
        alignItems: 'center',
        padding: 10,
        borderRadius: 12,
        borderWidth: 1.5,
        gap: 4,
    },
    notifyTypeTxt: {
        fontSize: 12,
        fontWeight: '600',
    },
    selectItem: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 12,
        borderRadius: 12,
        borderWidth: 1.5,
        marginBottom: 6,
        gap: 10,
    },
});
