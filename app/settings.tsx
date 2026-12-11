import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import {
    ArrowLeft,
    BookOpen,
    ChevronRight,
    Copy,
    Eye,
    EyeOff,
    FileText,
    HelpCircle,
    Info,
    Moon,
    Shield,
    Sun,
    Trash2,
    User as UserIcon,
} from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import {
    ActivityIndicator,
    ScrollView,
    StyleSheet,
    Switch,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import AppTextInput from '../components/AppTextInput';
import ConfirmModal from '../components/ConfirmModal';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { showAlert } from '../utils/alert';

export default function SettingsScreen() {
    const router = useRouter();
    const { theme, toggleTheme, colors } = useTheme();
    const { user, token: authToken, updateUser, logout } = useAuth();
    const [deleting, setDeleting] = useState(false);
    const [deleteModalVisible, setDeleteModalVisible] = useState(false);

    // Personalization state
    const [displayName, setDisplayName] = useState(user?.name || '');
    const [showNameToOthers, setShowNameToOthers] = useState(user?.showNameToOthers === true);
    const [publicId, setPublicId] = useState(user?.publicId || '');
    const [savingProfile, setSavingProfile] = useState(false);
    const [togglingVisibility, setTogglingVisibility] = useState(false);
    const [preferredRadius, setPreferredRadius] = useState('10');
    const [blockedUsers, setBlockedUsers] = useState<{ id: string; displayName: string; publicId?: string | null }[]>([]);
    const [unblockingId, setUnblockingId] = useState<string | null>(null);

    useEffect(() => {
        if (user?.name) setDisplayName(user.name);
        if (typeof user?.showNameToOthers === 'boolean') setShowNameToOthers(user.showNameToOthers);
        if (user?.publicId) setPublicId(user.publicId);
    }, [user?.name, user?.showNameToOthers, user?.publicId]);

    useEffect(() => {
        AsyncStorage.getItem('findmything_preferred_radius').then((r) => {
            if (r) setPreferredRadius(r);
        }).catch(() => {});

        const loadLatestProfile = async () => {
            const activeToken = authToken || (await AsyncStorage.getItem('token'));
            if (!activeToken) return;
            try {
                const [meRes, blockedRes] = await Promise.all([
                    fetch(`${API_URL}/auth/me?_t=${Date.now()}`, {
                        headers: { Authorization: `Bearer ${activeToken}` },
                    }),
                    fetch(`${API_URL}/users/blocked`, {
                        headers: { Authorization: `Bearer ${activeToken}` },
                    }),
                ]);
                if (meRes.ok) {
                    const data = await meRes.json();
                    if (data?.name) setDisplayName(data.name);
                    if (data?.publicId) setPublicId(data.publicId);
                    if (typeof data?.showNameToOthers === 'boolean') {
                        setShowNameToOthers(data.showNameToOthers);
                    }
                    await updateUser({
                        name: data.name,
                        publicId: data.publicId,
                        showNameToOthers: data.showNameToOthers === true,
                    });
                }
                if (blockedRes.ok) {
                    const blockedList = await blockedRes.json();
                    if (Array.isArray(blockedList)) {
                        setBlockedUsers(blockedList);
                    }
                }
            } catch {}
        };
        loadLatestProfile();
    }, [authToken]);

    const handleUnblockUser = async (targetId: string, name: string) => {
        const activeToken = authToken || (await AsyncStorage.getItem('token'));
        if (!activeToken) return;
        setUnblockingId(targetId);
        try {
            const res = await fetch(`${API_URL}/users/${targetId}/block`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${activeToken}` },
            });
            if (!res.ok) throw new Error('Failed to unblock user');
            setBlockedUsers(prev => prev.filter(u => u.id !== targetId));
            showAlert('Unblocked', `${name} has been unblocked.`);
        } catch (err: any) {
            showAlert('Error', err?.message || 'Could not unblock user.');
        } finally {
            setUnblockingId(null);
        }
    };

    const handleSaveDisplayName = async () => {
        const cleaned = displayName.trim();
        if (cleaned.length < 2) {
            showAlert('Invalid Name', 'Please enter a name with at least 2 characters.');
            return;
        }
        const activeToken = authToken || (await AsyncStorage.getItem('token'));
        if (!activeToken) return;
        setSavingProfile(true);
        try {
            const res = await fetch(`${API_URL}/auth/profile`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${activeToken}`,
                },
                body: JSON.stringify({ name: cleaned }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Could not update name');
            if (data?.user) {
                setDisplayName(data.user.name);
                if (data.user.publicId) setPublicId(data.user.publicId);
                await updateUser(data.user);
            }
            showAlert('Saved', 'Your display name has been updated.');
        } catch (err: any) {
            showAlert('Error', err?.message || 'Failed to update name.');
        } finally {
            setSavingProfile(false);
        }
    };

    const handleToggleNameVisibility = async (nextVal: boolean) => {
        const activeToken = authToken || (await AsyncStorage.getItem('token'));
        if (!activeToken) return;
        setShowNameToOthers(nextVal);
        setTogglingVisibility(true);
        try {
            const res = await fetch(`${API_URL}/auth/profile`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${activeToken}`,
                },
                body: JSON.stringify({ showNameToOthers: nextVal }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data?.error || 'Could not update preference');
            if (data?.user) {
                if (data.user.publicId) setPublicId(data.user.publicId);
                await updateUser(data.user);
            }
        } catch (err: any) {
            setShowNameToOthers(!nextVal);
            showAlert('Error', err?.message || 'Failed to update name visibility.');
        } finally {
            setTogglingVisibility(false);
        }
    };

    const handleCopyPublicId = async () => {
        if (!publicId) return;
        await Clipboard.setStringAsync(publicId);
        showAlert('Copied', `Your unique ID (${publicId}) was copied to clipboard.`);
    };

    const handleSelectPreferredRadius = async (r: string) => {
        setPreferredRadius(r);
        await AsyncStorage.setItem('findmything_preferred_radius', r).catch(() => {});
    };

    const handleDeleteAccount = () => {
        setDeleteModalVisible(true);
    };

    const executeDelete = async () => {
        try {
            setDeleting(true);
            const activeToken = authToken || (await AsyncStorage.getItem('token'));
            if (activeToken) {
                const res = await fetch(`${API_URL}/auth/account`, {
                    method: 'DELETE',
                    headers: { Authorization: `Bearer ${activeToken}` },
                });
                if (!res.ok) {
                    const errBody = await res.json().catch(() => ({}));
                    throw new Error(errBody?.error || 'Failed to delete account');
                }
            }
            setDeleteModalVisible(false);
            await logout();
            await AsyncStorage.clear();
            router.replace('/auth/login' as never);
        } catch (error: any) {
            console.error('Delete account error:', error);
            showAlert('Delete Failed', error?.message || 'Could not delete your account. Please try again.');
        } finally {
            setDeleting(false);
        }
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['top', 'left', 'right']}>
            <View style={[styles.header, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
                <TouchableOpacity onPress={() => router.back()} style={styles.backButton}>
                    <ArrowLeft size={24} color={colors.text} />
                </TouchableOpacity>
                <Text style={[styles.title, { color: colors.text }]}>Settings</Text>
                <View style={{ width: 32 }} />
            </View>

            <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
                {/* Personalization Section */}
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <Text style={[styles.cardTitle, { color: colors.text }]}>
                        Personalization
                    </Text>

                    {!user || !authToken ? (
                        <View style={{ gap: 10 }}>
                            <Text style={[styles.settingDescription, { color: colors.textSecondary }]}>
                                Sign in to customize your display name, control who sees your real name vs User ID, and view your unique ID.
                            </Text>
                            <TouchableOpacity
                                style={[styles.saveNameBtn, { backgroundColor: colors.primary, alignSelf: 'flex-start', paddingHorizontal: 18 }]}
                                onPress={() => router.push({ pathname: '/auth/login', params: { redirect: '/settings', hint: 'Sign in to edit your name and privacy controls' } } as never)}
                            >
                                <Text style={styles.saveNameText}>Login to Edit Profile</Text>
                            </TouchableOpacity>
                        </View>
                    ) : (
                        <>
                    <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>Display Name</Text>
                    <View style={styles.nameEditRow}>
                        <View style={[styles.nameInputWrap, { backgroundColor: colors.background, borderColor: colors.border }]}>
                            <UserIcon size={17} color={colors.textSecondary} />
                            <AppTextInput
                                style={[styles.nameInput, { color: colors.text }]}
                                value={displayName}
                                onChangeText={setDisplayName}
                                placeholder="Enter your name"
                                maxLength={60}
                            />
                        </View>
                        <TouchableOpacity
                            style={[styles.saveNameBtn, { backgroundColor: colors.primary, opacity: savingProfile ? 0.7 : 1 }]}
                            onPress={handleSaveDisplayName}
                            disabled={savingProfile}
                        >
                            {savingProfile ? (
                                <ActivityIndicator size="small" color="#FFF" />
                            ) : (
                                <Text style={styles.saveNameText}>Save</Text>
                            )}
                        </TouchableOpacity>
                    </View>

                    <View style={[styles.divider, { backgroundColor: colors.border, marginVertical: 12 }]} />

                    <View style={styles.settingRow}>
                        <View style={styles.settingLeft}>
                            {showNameToOthers ? (
                                <Eye size={20} color={colors.primary} />
                            ) : (
                                <EyeOff size={20} color="#F59E0B" />
                            )}
                            <View style={styles.settingTextContainer}>
                                <Text style={[styles.settingLabel, { color: colors.text }]}>
                                    Show My Name to Everyone
                                </Text>
                                <Text style={[styles.settingDescription, { color: colors.textSecondary }]}>
                                    {showNameToOthers
                                        ? 'Everyone can see your real name in chats, calls & reports'
                                        : `Visible only to people who saved your phone number — others see ${publicId || 'your User ID'}`}
                                </Text>
                            </View>
                        </View>
                        <Switch
                            value={showNameToOthers}
                            onValueChange={handleToggleNameVisibility}
                            disabled={togglingVisibility}
                            trackColor={{ false: colors.border, true: colors.primary }}
                            thumbColor={showNameToOthers ? '#FFF' : '#F4F3F4'}
                        />
                    </View>

                    {!!publicId && (
                        <TouchableOpacity
                            style={[styles.uniqueIdBox, { backgroundColor: colors.background, borderColor: colors.border }]}
                            onPress={handleCopyPublicId}
                            activeOpacity={0.75}
                        >
                            <View style={{ flex: 1 }}>
                                <Text style={[styles.uniqueIdLabel, { color: colors.textSecondary }]}>Unique User ID</Text>
                                <Text style={[styles.uniqueIdValue, { color: colors.text }]}>{publicId}</Text>
                            </View>
                            <Copy size={16} color={colors.primary} />
                        </TouchableOpacity>
                    )}
                        </>
                    )}

                    <View style={[styles.divider, { backgroundColor: colors.border, marginVertical: 12 }]} />

                    <Text style={[styles.inputLabel, { color: colors.textSecondary, marginBottom: 8 }]}>
                        Default Alert Radius
                    </Text>
                    <View style={styles.prefRadiusRow}>
                        {['1', '2', '5', '10'].map((r) => (
                            <TouchableOpacity
                                key={r}
                                style={[
                                    styles.prefRadiusChip,
                                    {
                                        borderColor: preferredRadius === r ? colors.primary : colors.border,
                                        backgroundColor: preferredRadius === r ? colors.primary : 'transparent',
                                    },
                                ]}
                                onPress={() => handleSelectPreferredRadius(r)}
                            >
                                <Text style={{ color: preferredRadius === r ? '#FFF' : colors.text, fontSize: 12, fontWeight: '700' }}>
                                    {r} km
                                </Text>
                            </TouchableOpacity>
                        ))}
                    </View>
                </View>

                {/* Appearance Section */}
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <Text style={[styles.cardTitle, { color: colors.text }]}>
                        Appearance
                    </Text>

                    <View style={styles.settingRow}>
                        <View style={styles.settingLeft}>
                            {theme === 'light' ? (
                                <Moon size={22} color={colors.text} />
                            ) : (
                                <Sun size={22} color={colors.text} />
                            )}
                            <View style={styles.settingTextContainer}>
                                <Text style={[styles.settingLabel, { color: colors.text }]}>
                                    Dark Mode
                                </Text>
                                <Text style={[styles.settingDescription, { color: colors.textSecondary }]}>
                                    {theme === 'dark' ? 'Currently using dark theme' : 'Switch to dark theme'}
                                </Text>
                            </View>
                        </View>
                        <Switch
                            value={theme === 'dark'}
                            onValueChange={toggleTheme}
                            trackColor={{ false: colors.border, true: colors.primary }}
                            thumbColor={theme === 'dark' ? '#FFF' : '#F4F3F4'}
                        />
                    </View>
                </View>

                {/* Blocked Users */}
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <Text style={[styles.cardTitle, { color: colors.text }]}>
                        Blocked Users
                    </Text>
                    {blockedUsers.length === 0 ? (
                        <Text style={[styles.settingDescription, { color: colors.textSecondary }]}>
                            No blocked users. You can block or report someone from their profile in Chats or Calls.
                        </Text>
                    ) : (
                        blockedUsers.map((bu, idx) => (
                            <View key={bu.id}>
                                {idx > 0 && <View style={[styles.divider, { backgroundColor: colors.border }]} />}
                                <View style={[styles.settingRow, { paddingVertical: 8 }]}>
                                    <View style={{ flex: 1, marginRight: 10 }}>
                                        <Text style={[styles.settingLabel, { color: colors.text }]}>{bu.displayName}</Text>
                                        {!!bu.publicId && (
                                            <Text style={[styles.settingDescription, { color: colors.textSecondary }]}>
                                                ID: {bu.publicId}
                                            </Text>
                                        )}
                                    </View>
                                    <TouchableOpacity
                                        style={{
                                            paddingHorizontal: 12,
                                            paddingVertical: 6,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: colors.primary,
                                        }}
                                        disabled={unblockingId === bu.id}
                                        onPress={() => handleUnblockUser(bu.id, bu.displayName)}
                                    >
                                        <Text style={{ color: colors.primary, fontSize: 12, fontWeight: '700' }}>
                                            {unblockingId === bu.id ? 'Unblocking...' : 'Unblock'}
                                        </Text>
                                    </TouchableOpacity>
                                </View>
                            </View>
                        ))
                    )}
                </View>

                {/* Support & Resources */}
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <Text style={[styles.cardTitle, { color: colors.text }]}>
                        Support & Guidance
                    </Text>

                    {/* Help & Support */}
                    <TouchableOpacity
                        style={styles.menuItem}
                        onPress={() => router.push('/help' as never)}
                        activeOpacity={0.7}
                    >
                        <View style={styles.menuLeft}>
                            <HelpCircle size={20} color={colors.primary} />
                            <View>
                                <Text style={[styles.menuLabel, { color: colors.text }]}>Help & Support</Text>
                                <Text style={[styles.menuSubtext, { color: colors.textSecondary }]}>
                                    FindBot AI Assistant & Troubleshooting
                                </Text>
                            </View>
                        </View>
                        <ChevronRight size={20} color={colors.border} />
                    </TouchableOpacity>

                    <View style={[styles.divider, { backgroundColor: colors.border }]} />

                    {/* About Us (Kept right after Help & Support) */}
                    <TouchableOpacity
                        style={styles.menuItem}
                        onPress={() => router.push('/about' as never)}
                        activeOpacity={0.7}
                    >
                        <View style={styles.menuLeft}>
                            <Info size={20} color={colors.primary} />
                            <View>
                                <Text style={[styles.menuLabel, { color: colors.text }]}>About Us</Text>
                                <Text style={[styles.menuSubtext, { color: colors.textSecondary }]}>
                                    Our Problem, Goal, and Vision
                                </Text>
                            </View>
                        </View>
                        <ChevronRight size={20} color={colors.border} />
                    </TouchableOpacity>

                    <View style={[styles.divider, { backgroundColor: colors.border }]} />

                    {/* App Manual */}
                    <TouchableOpacity
                        style={styles.menuItem}
                        onPress={() => router.push('/manual' as never)}
                        activeOpacity={0.7}
                    >
                        <View style={styles.menuLeft}>
                            <BookOpen size={20} color={colors.primary} />
                            <View>
                                <Text style={[styles.menuLabel, { color: colors.text }]}>App Manual</Text>
                                <Text style={[styles.menuSubtext, { color: colors.textSecondary }]}>
                                    Complete Feature & Safety Guide
                                </Text>
                            </View>
                        </View>
                        <ChevronRight size={20} color={colors.border} />
                    </TouchableOpacity>
                </View>

                {/* Legal & Policies */}
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                    <Text style={[styles.cardTitle, { color: colors.text }]}>
                        Legal & Policies
                    </Text>

                    <TouchableOpacity
                        style={styles.menuItem}
                        onPress={() => router.push('/privacy' as never)}
                        activeOpacity={0.7}
                    >
                        <View style={styles.menuLeft}>
                            <Shield size={20} color={colors.textSecondary} />
                            <View>
                                <Text style={[styles.menuLabel, { color: colors.text }]}>Privacy Policy</Text>
                                <Text style={[styles.menuSubtext, { color: colors.textSecondary }]}>
                                    Data permissions, consent & security
                                </Text>
                            </View>
                        </View>
                        <ChevronRight size={20} color={colors.border} />
                    </TouchableOpacity>

                    <View style={[styles.divider, { backgroundColor: colors.border }]} />

                    <TouchableOpacity
                        style={styles.menuItem}
                        onPress={() => router.push('/terms' as never)}
                        activeOpacity={0.7}
                    >
                        <View style={styles.menuLeft}>
                            <FileText size={20} color={colors.textSecondary} />
                            <View>
                                <Text style={[styles.menuLabel, { color: colors.text }]}>Terms of Service</Text>
                                <Text style={[styles.menuSubtext, { color: colors.textSecondary }]}>
                                    Fair use, rules & liability limits
                                </Text>
                            </View>
                        </View>
                        <ChevronRight size={20} color={colors.border} />
                    </TouchableOpacity>
                </View>

                {/* Account Actions */}
                {Boolean(user && authToken) && (
                <View style={[styles.card, { backgroundColor: colors.surface, borderColor: '#EF444455' }]}>
                    <Text style={[styles.cardTitle, { color: colors.text }]}>
                        Account Security
                    </Text>

                    <TouchableOpacity
                        style={styles.menuItem}
                        onPress={handleDeleteAccount}
                        disabled={deleting}
                        activeOpacity={0.7}
                    >
                        <View style={styles.menuLeft}>
                            <Trash2 size={20} color="#EF4444" />
                            <View>
                                <Text style={[styles.menuLabel, { color: '#EF4444' }]}>
                                    {deleting ? 'Deleting Account...' : 'Delete Account'}
                                </Text>
                                <Text style={[styles.menuSubtext, { color: colors.textSecondary }]}>
                                    Permanently remove your account and data
                                </Text>
                            </View>
                        </View>
                        <ChevronRight size={20} color="#EF444480" />
                    </TouchableOpacity>
                </View>
                )}
            </ScrollView>

            <ConfirmModal
                visible={deleteModalVisible}
                title="Delete Account?"
                message="Do you want to permanently delete your account? This removes your profile, complaints, items, and chat history and cannot be undone."
                confirmText="Delete"
                cancelText="Cancel"
                type="danger"
                loading={deleting}
                onCancel={() => { if (!deleting) setDeleteModalVisible(false); }}
                onConfirm={executeDelete}
            />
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
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: 1,
    },
    backButton: {
        padding: 6,
    },
    title: {
        fontSize: 18,
        fontWeight: '700',
    },
    content: {
        padding: 16,
        paddingBottom: 32,
        gap: 16,
    },
    card: {
        padding: 20,
        borderRadius: 14,
        borderWidth: 1,
    },
    cardTitle: {
        fontSize: 16,
        fontWeight: '700',
        marginBottom: 14,
    },
    settingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
    },
    settingLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        flex: 1,
    },
    settingTextContainer: {
        flex: 1,
    },
    settingLabel: {
        fontSize: 15,
        fontWeight: '600',
    },
    settingDescription: {
        fontSize: 13,
        marginTop: 2,
    },
    menuItem: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingVertical: 12,
    },
    menuLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        flex: 1,
    },
    menuLabel: {
        fontSize: 15,
        fontWeight: '600',
    },
    menuSubtext: {
        fontSize: 12,
        marginTop: 2,
    },
    divider: {
        height: 1,
        marginVertical: 4,
    },
    inputLabel: {
        fontSize: 12,
        fontWeight: '600',
        marginBottom: 6,
    },
    nameEditRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    nameInputWrap: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        height: 44,
    },
    nameInput: {
        flex: 1,
        fontSize: 15,
        fontWeight: '600',
    },
    saveNameBtn: {
        height: 44,
        paddingHorizontal: 16,
        borderRadius: 10,
        justifyContent: 'center',
        alignItems: 'center',
    },
    saveNameText: {
        color: '#FFF',
        fontSize: 14,
        fontWeight: '700',
    },
    uniqueIdBox: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        borderWidth: 1,
        marginTop: 12,
        gap: 8,
    },
    uniqueIdLabel: {
        fontSize: 11,
        fontWeight: '600',
    },
    uniqueIdValue: {
        fontSize: 14,
        fontWeight: '800',
        letterSpacing: 0.6,
        marginTop: 2,
    },
    prefRadiusRow: {
        flexDirection: 'row',
        gap: 8,
        flexWrap: 'wrap',
    },
    prefRadiusChip: {
        paddingHorizontal: 14,
        paddingVertical: 7,
        borderRadius: 18,
        borderWidth: 1.5,
    },
});
