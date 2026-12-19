import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import {
    AlertTriangle,
    ArrowLeft,
    Bot,
    CheckCircle2,
    HelpCircle,
    Send,
    Sparkles,
} from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import {
    ActivityIndicator,
    Keyboard,
    KeyboardAvoidingView,
    Platform,
    ScrollView,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppTextInput from '../components/AppTextInput';
import { API_URL } from '../constants/api';
import { useTheme } from '../contexts/ThemeContext';

interface Message {
    id: string;
    sender: 'user' | 'bot';
    text: string;
    timestamp: string;
}

const QUICK_PROMPTS = [
    { label: '🆘 Lost Wallet / Cards', query: 'I lost my wallet and cards. What should I do right now?' },
    { label: '📱 Lost Mobile Phone', query: 'I lost my smartphone. What emergency steps should I take?' },
    { label: '🛡️ Verify Ownership', query: 'How can I verify if someone actually owns the item I found?' },
    { label: '🤝 Secure QR Handover', query: 'How does the secure QR Handover work step by step?' },
    { label: '📞 Audio Call Troubleshooting', query: 'My audio call is not working or there is no sound. How do I fix it?' },
    { label: '⚠️ Suspicious User / Ransom', query: 'Someone is asking for courier charges or money before returning my item. Is it safe?' },
    { label: '💬 Message Status Ticks', query: 'What do single tick, double tick, and blue tick mean in chat?' },
    { label: '💡 Safe Meetup Locations', query: 'Where should I meet the other person for safe item return?' },
];

const HELP_CHAT_STORAGE_KEY = 'findmything_help_ai_chat_v1';
const HELP_CHAT_TTL_MS = 24 * 60 * 60 * 1000; // 1 day (24 hours)

function buildWelcomeMessage(): Message {
    return {
        id: 'welcome-1',
        sender: 'bot',
        text: `👋 Hi! I am FindBot, your FindMyThing AI Assistant.\n\nAsk me anything about tracking complaints, filing lost/found reports, chat & calls, verification, communities, or recovery safety!`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };
}

function getClientFallbackAnswer(query: string): string {
    const q = (query || '').toLowerCase();
    if (q.includes('track') || q.includes('complaint') || q.includes('status') || q.includes('my lost') || q.includes('edit report')) {
        return `📋 How to Track & Manage Your Filed Complaints in FindMyThing:\n\n1. Open Account Details: Tap the Profile icon (top-right on Home or in the header) or open the Hamburger Menu (≡) → "Account Details".\n\n2. Go to "My Complaints": Switch between the "Active" tab (Open & Notified complaints) and "Closed" tab.\n\n3. On any complaint card you can:\n• Tap "Leads" (if matches exist) to view matched found items, verify ownership, chat, or call.\n• Tap "Edit Report" to update item details, date/time, location, or notify scope.\n• Tap "Close" or "Mark Resolved" once recovered, or "Raise Again" if needed.\n\n4. Notifications (Bell icon 🔔): Shows smart match alerts, claims from finders, messages, and missed calls.`;
    }
    if (q.includes('menu') || q.includes('community') || q.includes('communities') || q.includes('organization') || q.includes('history')) {
        return `🧭 Navigating FindMyThing Menus:\n\n• Home Screen: Choose "I Lost Something" (search/file complaint) or "I Found Something" (browse nearby complaints or tap "Report New Item").\n• Top Header: Profile icon (Account Details), Bell icon (Notifications), and ≡ Hamburger Menu.\n• Inside ≡ Menu: Account Details, Settings, Messages, Call History, Communities, Organizations, App Manual, and Help & Support.`;
    }
    if (q.includes('wallet') || q.includes('purse') || q.includes('card') || q.includes('bank') || q.includes('debit') || q.includes('atm')) {
        return `🚨 Critical Action Checklist for Lost Wallet / Cards:\n\n1. Block Cards Instantly: Open your mobile banking app or call your bank's hotline to freeze debit & credit cards right away.\n\n2. Lodge a Police Lost Report (NCR): Report missing IDs (Aadhaar, Driving License, PAN) on your police portal to protect against misuse.\n\n3. Report in FindMyThing: On Home tap "I Lost Something", select Category "Wallet / Purse", choose your GPS or Map Pin location, add Date & Time Lost, and describe outer details without revealing card numbers.\n\n4. Track Matches: Check Notifications (Bell 🔔) or Account Details → My Complaints → Active.`;
    }
    if (q.includes('phone') || q.includes('mobile') || q.includes('android') || q.includes('iphone')) {
        return `🚨 Emergency Steps for Lost Phone:\n\n1. Locate & Lock Remotely:\n• Android: Visit google.com/android/find\n• iPhone: Visit icloud.com/find (activate Lost Mode)\n\n2. Block Your SIM Card: Contact your mobile operator immediately to block OTP theft.\n\n3. Block IMEI on CEIR: Visit ceir.gov.in to block your device IMEI across Indian networks.\n\n4. Search / File in FindMyThing: Tap "I Lost Something" on Home, choose your Map Pin or Current Location, set Date & Time Lost, and describe the model/case without sharing passcodes.`;
    }
    if (q.includes('verify') || q.includes('ownership') || q.includes('proof') || q.includes('claim')) {
        return `🛡️ How Ownership Verification Works in FindMyThing:\n\n1. Secret Questions: When reporting a found item ("I Found Something" → "Report New Item"), finders hide item photos and set specific secret security questions only the real owner knows.\n\n2. Claim Verification: The owner answers the secret questions (with AI semantic verification & follow-up questions if needed).\n\n3. Safe Contact: Only after verification unlocks can you start an In-App Chat (Messages) or Voice Call cleanly.`;
    }
    if (q.includes('call') || q.includes('audio') || q.includes('mic') || q.includes('sound')) {
        return `📞 Voice Calls & Call History:\n\n1. Microphone Permission: Ensure FindMyThing has microphone permission allowed in phone/browser settings.\n\n2. Single Ring & Timeout: Unanswered outgoing calls automatically cut off after 60 seconds and record as a Missed Call.\n\n3. View Past Calls: Open Menu (≡) → "Call History" (below Messages) to call back or message directly.\n\n4. Call Controls: Use Mute and Speaker toggles anytime during a call.`;
    }
    if (q.includes('money') || q.includes('ransom') || q.includes('fee') || q.includes('charge') || q.includes('scam') || q.includes('pay')) {
        return `⚠️ SCAM ALERT — Never Pay Upfront Fees:\n\n1. Never transfer advance courier fees or deposits before inspecting your item in person.\n\n2. Meet only in safe public places (police desk, metro station, busy public hall).`;
    }
    if (q.includes('tick') || q.includes('message') || q.includes('chat')) {
        return `💬 In-App Chat Guide:\n\n• Ticks: ✓ Sent, ✓✓ Delivered, Blue ✓✓ Read.\n• Delete: Long-press any message inside a chat (or any chat in Menu → Messages) to delete it.\n• Attachments: Tap '+' inside chat to send a photo or Google Maps pin.`;
    }
    if (q.includes('safe') || q.includes('meet') || q.includes('location')) {
        return `📍 Safe Meetup & Location Tips:\n\n• Always pick locations via "Use my current location" or "Select on Map" for accurate coordinates ("See on Map" uses your pinned GPS).\n• Conduct item handovers during daytime in crowded public spots or near security desks.`;
    }
    return `👋 I am FindBot, your FindMyThing AI Assistant!\n\nAsk me how to:\n• Track complaints (Account Details → My Complaints)\n• Use "I Lost Something" or "I Found Something" → Report New Item\n• Answer security questions & claim matches\n• Use Messages, Call History, Communities, or Organizations`;
}

function formatBotReply(raw: string): string {
    const trimmed = (raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    if (trimmed.startsWith('{')) {
        try {
            const parsed: any = JSON.parse(trimmed);
            const root = parsed.response || parsed;
            const parts: string[] = [];
            const mainText = root.text || root.message || root.reply || root.answer;
            if (typeof mainText === 'string' && mainText.trim()) parts.push(mainText.trim());
            const items = root.actions || root.steps || root.bullets || [];
            if (Array.isArray(items)) {
                for (const item of items) {
                    if (typeof item === 'string' && item.trim()) parts.push(`• ${item.trim()}`);
                    else if (item && typeof item === 'object' && (item.text || item.label || item.description)) {
                        parts.push(`• ${String(item.text || item.label || item.description).trim()}`);
                    }
                }
            }
            if (parts.length > 0) return parts.join('\n\n');
        } catch {}
    }
    return trimmed;
}

export default function HelpScreen() {
    const router = useRouter();
    const { colors } = useTheme();
    const scrollViewRef = useRef<ScrollView>(null);
    const [keyboardHeight, setKeyboardHeight] = useState(0);

    // Native keyboard listener (iOS & Android)
    useEffect(() => {
        if (Platform.OS === 'web') return;
        const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
        const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
        const showSub = Keyboard.addListener(showEvent, (e) => {
            setKeyboardHeight(e.endCoordinates.height);
            setTimeout(() => scrollViewRef.current?.scrollToEnd({ animated: true }), 100);
        });
        const hideSub = Keyboard.addListener(hideEvent, () => {
            setKeyboardHeight(0);
        });
        return () => {
            showSub.remove();
            hideSub.remove();
        };
    }, []);

    // Mobile Web virtual keyboard listener
    useEffect(() => {
        if (Platform.OS === 'web' && typeof window !== 'undefined' && window.visualViewport) {
            const handleViewportChange = () => {
                if (window.visualViewport) {
                    const diff = window.innerHeight - window.visualViewport.height;
                    setKeyboardHeight(diff > 80 ? diff : 0);
                    setTimeout(() => scrollViewRef.current?.scrollToEnd({ animated: true }), 100);
                }
            };
            window.visualViewport.addEventListener('resize', handleViewportChange);
            window.visualViewport.addEventListener('scroll', handleViewportChange);
            return () => {
                window.visualViewport?.removeEventListener('resize', handleViewportChange);
                window.visualViewport?.removeEventListener('scroll', handleViewportChange);
            };
        }
    }, []);

    const [messages, setMessages] = useState<Message[]>([buildWelcomeMessage()]);
    const [chatHydrated, setChatHydrated] = useState(false);
    const [inputText, setInputText] = useState('');
    const [loading, setLoading] = useState(false);

    // Restore Help AI conversation persisted for up to 24 hours
    useEffect(() => {
        (async () => {
            try {
                const raw = await AsyncStorage.getItem(HELP_CHAT_STORAGE_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (
                        typeof parsed?.savedAt === 'number' &&
                        Date.now() - parsed.savedAt < HELP_CHAT_TTL_MS &&
                        Array.isArray(parsed?.messages) &&
                        parsed.messages.length > 0
                    ) {
                        setMessages(parsed.messages);
                    } else {
                        await AsyncStorage.removeItem(HELP_CHAT_STORAGE_KEY);
                    }
                }
            } catch {}
            setChatHydrated(true);
        })();
    }, []);

    useEffect(() => {
        if (!chatHydrated) return;
        AsyncStorage.setItem(
            HELP_CHAT_STORAGE_KEY,
            JSON.stringify({ savedAt: Date.now(), messages: messages.slice(-40) })
        ).catch(() => {});
    }, [messages, chatHydrated]);

    useEffect(() => {
        setTimeout(() => {
            scrollViewRef.current?.scrollToEnd({ animated: true });
        }, 150);
    }, [messages, loading]);

    const handleSend = async (textToSend?: string) => {
        const query = (textToSend || inputText).trim();
        if (!query || loading) return;

        const userMsg: Message = {
            id: `user-${Date.now()}`,
            sender: 'user',
            text: query,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        };

        const newMessages = [...messages, userMsg];
        setMessages(newMessages);
        setInputText('');
        setLoading(true);

        try {
            const token = await AsyncStorage.getItem('token');
            const res = await fetch(`${API_URL}/ai/support-assistant`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                },
                body: JSON.stringify({
                    message: query,
                    history: messages.slice(-4).map(m => ({ sender: m.sender, text: m.text })),
                }),
            });

            if (res.ok) {
                const data = await res.json();
                if (data.reply) {
                    setMessages(prev => [
                        ...prev,
                        {
                            id: `bot-${Date.now()}`,
                            sender: 'bot',
                            text: formatBotReply(data.reply),
                            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                        },
                    ]);
                    setLoading(false);
                    return;
                }
            }
            throw new Error('Fallback needed');
        } catch (err) {
            // Intelligent client-side fallback
            const fallback = getClientFallbackAnswer(query);
            setMessages(prev => [
                ...prev,
                {
                    id: `bot-${Date.now()}`,
                    sender: 'bot',
                    text: fallback,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                },
            ]);
        } finally {
            setLoading(false);
        }
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['top', 'bottom', 'left', 'right']}>
            {/* Header */}
            <View style={[styles.header, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
                <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
                    <ArrowLeft size={24} color={colors.text} />
                </TouchableOpacity>
                <View style={styles.headerTitleContainer}>
                    <View style={styles.titleRow}>
                        <Bot size={20} color={colors.primary} />
                        <Text style={[styles.title, { color: colors.text }]}>Help & Support</Text>
                    </View>
                    <View style={styles.onlineBadge}>
                        <View style={styles.onlineDot} />
                        <Text style={styles.onlineText}>FindBot AI Online</Text>
                    </View>
                </View>
                <TouchableOpacity
                    onPress={() => router.push('/manual' as never)}
                    style={[styles.manualButton, { borderColor: colors.border }]}
                >
                    <Text style={[styles.manualButtonText, { color: colors.primary }]}>Manual</Text>
                </TouchableOpacity>
            </View>

            <View style={{ flex: 1 }}>
                {/* Chat Messages */}
                <ScrollView
                    ref={scrollViewRef}
                    style={styles.chatArea}
                    contentContainerStyle={styles.chatContent}
                    keyboardShouldPersistTaps="handled"
                >
                    {/* Security Notice Card */}
                    <View style={[styles.securityNotice, { backgroundColor: 'rgba(239, 68, 68, 0.08)', borderColor: 'rgba(239, 68, 68, 0.25)' }]}>
                        <AlertTriangle size={18} color="#EF4444" style={{ marginTop: 2 }} />
                        <View style={{ flex: 1, marginLeft: 8 }}>
                            <Text style={styles.securityTitle}>Urgent Safety Rule</Text>
                            <Text style={[styles.securityBody, { color: colors.textSecondary }]}>
                                Never pay advance courier fees or ransom to anyone claiming to have your item. Always meet in safe public areas.
                            </Text>
                        </View>
                    </View>

                    {messages.map(item => (
                        <View
                            key={item.id}
                            style={[
                                styles.messageRow,
                                item.sender === 'user' ? styles.userRow : styles.botRow,
                            ]}
                        >
                            {item.sender === 'bot' && (
                                <View style={[styles.avatar, { backgroundColor: colors.primary }]}>
                                    <Bot size={16} color="#FFF" />
                                </View>
                            )}
                            <View
                                style={[
                                    styles.bubble,
                                    item.sender === 'user'
                                        ? [styles.userBubble, { backgroundColor: colors.primary }]
                                        : [styles.botBubble, { backgroundColor: colors.surface, borderColor: colors.border }],
                                ]}
                            >
                                <Text
                                    style={[
                                        styles.messageText,
                                        { color: item.sender === 'user' ? '#FFF' : colors.text },
                                    ]}
                                >
                                    {item.text}
                                </Text>
                                <Text
                                    style={[
                                        styles.timestamp,
                                        { color: item.sender === 'user' ? 'rgba(255,255,255,0.7)' : colors.textSecondary },
                                    ]}
                                >
                                    {item.timestamp}
                                </Text>
                            </View>
                        </View>
                    ))}

                    {loading && (
                        <View style={[styles.messageRow, styles.botRow]}>
                            <View style={[styles.avatar, { backgroundColor: colors.primary }]}>
                                <Bot size={16} color="#FFF" />
                            </View>
                            <View style={[styles.bubble, styles.botBubble, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                <View style={styles.typingContainer}>
                                    <ActivityIndicator size="small" color={colors.primary} />
                                    <Text style={[styles.typingText, { color: colors.textSecondary }]}>FindBot is thinking...</Text>
                                </View>
                            </View>
                        </View>
                    )}

                    {/* Quick Suggestion Pills */}
                    <View style={styles.suggestionsSection}>
                        <View style={styles.suggestionsHeader}>
                            <Sparkles size={16} color={colors.primary} />
                            <Text style={[styles.suggestionsTitle, { color: colors.textSecondary }]}>Common Scenarios & Guides</Text>
                        </View>
                        <View style={styles.pillsContainer}>
                            {QUICK_PROMPTS.map((prompt, index) => (
                                <TouchableOpacity
                                    key={index}
                                    style={[styles.pill, { backgroundColor: colors.surface, borderColor: colors.border }]}
                                    onPress={() => handleSend(prompt.query)}
                                    activeOpacity={0.7}
                                >
                                    <Text style={[styles.pillText, { color: colors.text }]}>{prompt.label}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>
                    </View>
                </ScrollView>

                {/* Input Bar */}
                <View style={[styles.inputContainer, { backgroundColor: colors.surface, borderTopColor: colors.border, marginBottom: keyboardHeight }]}>
                    <AppTextInput
                        bordered
                        style={[styles.textInput, { color: colors.text, backgroundColor: colors.background }]}
                        placeholder="Ask FindBot about any issue or feature..."
                        value={inputText}
                        onChangeText={setInputText}
                        onSubmitEditing={() => handleSend()}
                        returnKeyType="send"
                        multiline
                    />
                    <TouchableOpacity
                        style={[
                            styles.sendButton,
                            { backgroundColor: inputText.trim() ? colors.primary : colors.border },
                        ]}
                        onPress={() => handleSend()}
                        disabled={!inputText.trim() || loading}
                    >
                        <Send size={18} color="#FFF" />
                    </TouchableOpacity>
                </View>
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: 1,
        gap: 12,
    },
    backButton: {
        padding: 6,
    },
    headerTitleContainer: {
        flex: 1,
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    title: {
        fontSize: 18,
        fontWeight: '700',
    },
    onlineBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 2,
        gap: 5,
    },
    onlineDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: '#10B981',
    },
    onlineText: {
        fontSize: 12,
        color: '#10B981',
        fontWeight: '500',
    },
    manualButton: {
        paddingHorizontal: 13,
        paddingVertical: 6,
        borderRadius: 9999,
        borderWidth: 1,
    },
    manualButtonText: {
        fontSize: 12,
        fontWeight: '600',
    },
    chatArea: {
        flex: 1,
    },
    chatContent: {
        padding: 16,
        gap: 10,
        maxWidth: 840,
        width: '100%',
        alignSelf: 'center',
    },
    securityNotice: {
        flexDirection: 'row',
        padding: 12,
        borderRadius: 18,
        borderWidth: 1,
        marginBottom: 6,
    },
    securityTitle: {
        fontSize: 13,
        fontWeight: '700',
        color: '#EF4444',
        marginBottom: 2,
    },
    securityBody: {
        fontSize: 12,
        lineHeight: 16,
    },
    messageRow: {
        flexDirection: 'row',
        alignItems: 'flex-end',
        marginVertical: 4,
        gap: 8,
    },
    userRow: {
        justifyContent: 'flex-end',
    },
    botRow: {
        justifyContent: 'flex-start',
    },
    avatar: {
        width: 30,
        height: 30,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 4,
    },
    bubble: {
        maxWidth: '82%',
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 16,
    },
    userBubble: {
        borderBottomRightRadius: 4,
    },
    botBubble: {
        borderBottomLeftRadius: 4,
        borderWidth: 1,
    },
    messageText: {
        fontSize: 13,
        lineHeight: 19,
    },
    timestamp: {
        fontSize: 10,
        marginTop: 4,
        alignSelf: 'flex-end',
    },
    typingContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingVertical: 4,
    },
    typingText: {
        fontSize: 13,
        fontStyle: 'italic',
    },
    suggestionsSection: {
        marginTop: 16,
        paddingTop: 12,
        borderTopWidth: 1,
        borderTopColor: 'rgba(150, 150, 150, 0.15)',
    },
    suggestionsHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginBottom: 10,
    },
    suggestionsTitle: {
        fontSize: 12,
        fontWeight: '600',
        textTransform: 'uppercase',
        letterSpacing: 0.5,
    },
    pillsContainer: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    pill: {
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 20,
        borderWidth: 1,
    },
    pillText: {
        fontSize: 13,
        fontWeight: '500',
    },
    inputContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderTopWidth: 1,
        gap: 10,
    },
    textInput: {
        flex: 1,
        minHeight: 40,
        maxHeight: 100,
        borderWidth: 1,
        borderRadius: 20,
        paddingHorizontal: 16,
        paddingVertical: 8,
        fontSize: 14,
    },
    sendButton: {
        width: 40,
        height: 40,
        borderRadius: 20,
        alignItems: 'center',
        justifyContent: 'center',
    },
});
