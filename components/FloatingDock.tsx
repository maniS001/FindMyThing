import { usePathname, useRouter } from 'expo-router';
import { Compass, Home, Map as MapIcon, MessageCircle, PlusCircle, User } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';

export type DockTab = 'home' | 'map' | 'post' | 'chat' | 'profile';

interface FloatingDockProps {
    activeTab: DockTab;
    unreadMessages?: number;
    onPostPress?: () => void;
}

export default function FloatingDock({ activeTab, unreadMessages, onPostPress }: FloatingDockProps) {
    const router = useRouter();
    const pathname = usePathname();
    const { width } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const { colors } = useTheme();
    const { token, user } = useAuth();
    const [fetchedUnread, setFetchedUnread] = useState(0);

    const isDesktopWeb = Platform.OS === 'web' && width >= 960;

    useEffect(() => {
        if (typeof unreadMessages === 'number') return;
        if (!token) {
            setFetchedUnread(0);
            return;
        }
        let cancelled = false;
        const load = () => {
            fetch(`${API_URL}/conversations`, { headers: { Authorization: `Bearer ${token}` } })
                .then((r) => (r.ok ? r.json() : []))
                .then((list) => {
                    if (cancelled || !Array.isArray(list)) return;
                    const count = list.reduce((sum: number, c: any) => sum + (Number(c?.unreadCount) || 0), 0);
                    setFetchedUnread(count);
                })
                .catch(() => {});
        };
        load();
        const interval = setInterval(load, 30000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [token, pathname, unreadMessages]);

    if (isDesktopWeb) return null;

    const badgeCount = typeof unreadMessages === 'number' ? unreadMessages : fetchedUnread;
    const isLoggedIn = Boolean(token && user);

    const goProtected = (route: string) => {
        if (!isLoggedIn) {
            router.push({ pathname: '/auth/login', params: { redirect: route } } as never);
            return;
        }
        if (pathname !== route) router.push(route as never);
    };

    const dockWidth = Math.min(372, Math.max(300, width - 24));
    const bottomOffset = Math.max(12, insets.bottom + 8);

    return (
        <View pointerEvents="box-none" style={[styles.anchor, { bottom: bottomOffset }]}>
            <View
                style={[
                    styles.dock,
                    {
                        width: dockWidth,
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                    },
                ]}
            >
                <TouchableOpacity
                    style={styles.tab}
                    activeOpacity={0.75}
                    onPress={() => pathname !== '/' && router.push('/' as never)}
                >
                    <Home size={20} color={activeTab === 'home' ? colors.primary : colors.textSecondary} strokeWidth={activeTab === 'home' ? 2.4 : 2} />
                    <Text style={[styles.label, { color: activeTab === 'home' ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
                        Home
                    </Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={styles.tab}
                    activeOpacity={0.75}
                    onPress={() => pathname !== '/map' && router.push('/map' as never)}
                >
                    <MapIcon size={20} color={activeTab === 'map' ? colors.primary : colors.textSecondary} strokeWidth={activeTab === 'map' ? 2.4 : 2} />
                    <Text style={[styles.label, { color: activeTab === 'map' ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
                        Map
                    </Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={[styles.postPill, { backgroundColor: colors.primary }]}
                    activeOpacity={0.85}
                    onPress={() => {
                        if (onPostPress) {
                            onPostPress();
                        } else if (pathname !== '/victim/search') {
                            router.push('/victim/search' as never);
                        }
                    }}
                >
                    <PlusCircle size={18} color="#FFFFFF" />
                    <Text style={styles.postText}>Post</Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={styles.tab}
                    activeOpacity={0.75}
                    onPress={() => goProtected('/chat')}
                >
                    <View style={styles.iconWrap}>
                        <MessageCircle size={20} color={activeTab === 'chat' ? colors.primary : colors.textSecondary} strokeWidth={activeTab === 'chat' ? 2.4 : 2} />
                        {badgeCount > 0 && (
                            <View style={[styles.badge, { backgroundColor: colors.primary }]}>
                                <Text style={styles.badgeText}>{badgeCount > 99 ? '99+' : badgeCount}</Text>
                            </View>
                        )}
                    </View>
                    <Text style={[styles.label, { color: activeTab === 'chat' ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
                        Chats
                    </Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={styles.tab}
                    activeOpacity={0.75}
                    onPress={() => goProtected('/account')}
                >
                    <User size={20} color={activeTab === 'profile' ? colors.primary : colors.textSecondary} strokeWidth={activeTab === 'profile' ? 2.4 : 2} />
                    <Text style={[styles.label, { color: activeTab === 'profile' ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
                        Profile
                    </Text>
                </TouchableOpacity>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    anchor: {
        position: 'absolute',
        left: 0,
        right: 0,
        alignItems: 'center',
        zIndex: 40,
    },
    dock: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-around',
        borderRadius: 9999,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderWidth: 1,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.14,
        shadowRadius: 28,
        elevation: 10,
    },
    tab: {
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 8,
        paddingVertical: 3,
        gap: 2,
        minWidth: 52,
    },
    iconWrap: {
        position: 'relative',
    },
    label: {
        fontSize: 11,
        fontWeight: '600',
    },
    postPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        borderRadius: 9999,
        paddingHorizontal: 15,
        paddingVertical: 9,
        shadowColor: '#2563EB',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.25,
        shadowRadius: 10,
        elevation: 4,
    },
    postText: {
        color: '#FFFFFF',
        fontSize: 13.5,
        fontWeight: '700',
    },
    badge: {
        position: 'absolute',
        top: -5,
        right: -9,
        minWidth: 18,
        height: 18,
        borderRadius: 9,
        paddingHorizontal: 4,
        alignItems: 'center',
        justifyContent: 'center',
    },
    badgeText: {
        color: '#FFFFFF',
        fontSize: 10,
        fontWeight: '700',
    },
});
