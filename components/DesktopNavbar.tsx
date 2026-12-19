import { usePathname, useRouter } from 'expo-router';
import { Bell, Compass, MapPin, Menu, MessageCircle, PlusCircle, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import AppMenuModal from './AppMenuModal';
import AppTextInput from './AppTextInput';

interface DesktopNavbarProps {
    activeRoute?: 'home' | 'map' | 'post' | 'chat' | 'profile';
    locationLabel?: string;
    searchQuery?: string;
    onSearchChange?: (val: string) => void;
    onSearchSubmit?: () => void;
    searchPlaceholder?: string;
    hasCustomFilter?: boolean;
    onFilterPress?: () => void;
    onPostPress?: () => void;
    unreadNotifications?: number;
    unreadMessages?: number;
}

export default function DesktopNavbar({
    activeRoute = 'home',
    locationLabel = 'All Locations',
    searchQuery,
    onSearchChange,
    onSearchSubmit,
    searchPlaceholder = 'Search lost items, complaints, or areas...',
    hasCustomFilter = false,
    onFilterPress,
    onPostPress,
    unreadNotifications,
    unreadMessages,
}: DesktopNavbarProps) {
    const router = useRouter();
    const pathname = usePathname();
    const { width } = useWindowDimensions();
    const { colors } = useTheme();
    const { token, user } = useAuth();
    const [fetchedNotifs, setFetchedNotifs] = useState(0);
    const [fetchedMsgs, setFetchedMsgs] = useState(0);
    const [menuVisible, setMenuVisible] = useState(false);

    const isDesktopWeb = Platform.OS === 'web' && width >= 960;

    useEffect(() => {
        if (!token) {
            setFetchedNotifs(0);
            setFetchedMsgs(0);
            return;
        }
        let cancelled = false;
        const load = async () => {
            try {
                const [nr, cr] = await Promise.all([
                    typeof unreadNotifications === 'number'
                        ? null
                        : fetch(`${API_URL}/notifications/unread-count`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null),
                    typeof unreadMessages === 'number'
                        ? null
                        : fetch(`${API_URL}/conversations`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null),
                ]);
                if (!cancelled && nr && nr.ok) {
                    const nd = await nr.json().catch(() => null);
                    if (nd && typeof nd.count === 'number') setFetchedNotifs(nd.count);
                }
                if (!cancelled && cr && cr.ok) {
                    const cd = await cr.json().catch(() => null);
                    if (Array.isArray(cd)) {
                        setFetchedMsgs(cd.reduce((sum: number, c: any) => sum + (Number(c?.unreadCount) || 0), 0));
                    }
                }
            } catch {}
        };
        load();
        const interval = setInterval(load, 30000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [token, pathname, unreadNotifications, unreadMessages]);

    if (!isDesktopWeb) return null;

    const notifCount = typeof unreadNotifications === 'number' ? unreadNotifications : fetchedNotifs;
    const msgCount = typeof unreadMessages === 'number' ? unreadMessages : fetchedMsgs;
    const isLoggedIn = Boolean(token && user);

    const goProtected = (route: string, hint?: string) => {
        if (!isLoggedIn) {
            router.push({ pathname: '/auth/login', params: hint ? { redirect: route, hint } : { redirect: route } } as never);
            return;
        }
        if (pathname !== route) router.push(route as never);
    };

    return (
        <View style={[styles.wrapper, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
            <View style={styles.inner}>
                {/* Left: Brand + Location */}
                <View style={styles.left}>
                    <TouchableOpacity style={styles.brand} activeOpacity={0.8} onPress={() => router.push('/' as never)}>
                        <View style={[styles.logoCircle, { backgroundColor: colors.primary }]}>
                            <Compass size={20} color="#FFFFFF" />
                        </View>
                        <Text style={[styles.brandText, { color: colors.text }]}>FindMyThing</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.locationPill, { backgroundColor: colors.surfaceContainer }]}
                        activeOpacity={0.8}
                        onPress={onFilterPress}
                    >
                        <MapPin size={14} color={colors.primary} />
                        <Text style={[styles.locationText, { color: colors.text }]} numberOfLines={1}>
                            {locationLabel}
                        </Text>
                    </TouchableOpacity>
                </View>

                {/* Center: Search */}
                {onSearchChange !== undefined && (
                    <View style={styles.center}>
                        <View style={[styles.searchBox, { backgroundColor: colors.surfaceLow, borderColor: hasCustomFilter ? colors.primary : colors.border }]}>
                            <Search size={17} color={colors.textSecondary} />
                            <AppTextInput
                                style={[styles.searchInput, { color: colors.text }]}
                                placeholder={searchPlaceholder}
                                value={searchQuery ?? ''}
                                onChangeText={onSearchChange}
                                returnKeyType="search"
                                onSubmitEditing={onSearchSubmit}
                            />
                            {!!searchQuery && (
                                <TouchableOpacity onPress={() => onSearchChange('')}>
                                    <X size={16} color={colors.textSecondary} />
                                </TouchableOpacity>
                            )}
                            {onFilterPress && (
                                <TouchableOpacity
                                    onPress={onFilterPress}
                                    style={[
                                        styles.inlineFilterBtn,
                                        hasCustomFilter && { backgroundColor: colors.surfaceVariant },
                                    ]}
                                >
                                    <SlidersHorizontal size={16} color={hasCustomFilter ? colors.primary : colors.textSecondary} />
                                </TouchableOpacity>
                            )}
                        </View>
                    </View>
                )}

                {/* Right: Actions */}
                <View style={styles.right}>
                    <TouchableOpacity
                        style={[styles.navLink, activeRoute === 'home' && { backgroundColor: colors.surfaceVariant }]}
                        onPress={() => pathname !== '/' && router.push('/' as never)}
                    >
                        <Text style={[styles.navLinkText, { color: activeRoute === 'home' ? colors.primary : colors.textSecondary }]}>
                            Explore
                        </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.navLink, activeRoute === 'map' && { backgroundColor: colors.surfaceVariant }]}
                        onPress={() => pathname !== '/map' && router.push('/map' as never)}
                    >
                        <Text style={[styles.navLinkText, { color: activeRoute === 'map' ? colors.primary : colors.textSecondary }]}>
                            Map
                        </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.navLink, activeRoute === 'chat' && { backgroundColor: colors.surfaceVariant }]}
                        onPress={() => goProtected('/chat')}
                    >
                        <View style={styles.chatLabelRow}>
                            <MessageCircle size={16} color={activeRoute === 'chat' ? colors.primary : colors.textSecondary} />
                            <Text style={[styles.navLinkText, { color: activeRoute === 'chat' ? colors.primary : colors.textSecondary }]}>
                                Chats
                            </Text>
                            {msgCount > 0 && (
                                <View style={[styles.countChip, { backgroundColor: colors.primary }]}>
                                    <Text style={styles.countChipText}>{msgCount > 99 ? '99+' : msgCount}</Text>
                                </View>
                            )}
                        </View>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.bellBtn, { backgroundColor: colors.surfaceContainer }]}
                        onPress={() => goProtected('/notifications', 'Sign in to view your notifications')}
                    >
                        <Bell size={18} color={colors.text} />
                        {notifCount > 0 && <View style={[styles.dot, { backgroundColor: colors.error }]} />}
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.postBtn, { backgroundColor: colors.primary }]}
                        activeOpacity={0.85}
                        onPress={() => {
                            if (onPostPress) onPostPress();
                            else router.push('/victim/search' as never);
                        }}
                    >
                        <PlusCircle size={17} color="#FFFFFF" />
                        <Text style={styles.postBtnText}>Post Lost / Found</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.accountPill, { backgroundColor: activeRoute === 'profile' ? colors.surfaceVariant : colors.surfaceContainer }]}
                        activeOpacity={0.8}
                        onPress={() => (isLoggedIn ? router.push('/account' as never) : router.push('/auth/login' as never))}
                    >
                        <Text style={[styles.accountText, { color: activeRoute === 'profile' ? colors.primary : colors.text }]}>
                            {isLoggedIn ? (user?.name?.split(' ')[0] || 'Profile') : 'Log In'}
                        </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={[styles.bellBtn, { backgroundColor: colors.surfaceContainer }]}
                        onPress={() => setMenuVisible(true)}
                        accessibilityLabel="Open menu"
                    >
                        <Menu size={18} color={colors.text} />
                    </TouchableOpacity>
                </View>
            </View>
            <AppMenuModal visible={menuVisible} onClose={() => setMenuVisible(false)} />
        </View>
    );
}

const styles = StyleSheet.create({
    wrapper: {
        width: '100%',
        borderBottomWidth: 1,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 3,
        zIndex: 30,
    },
    inner: {
        width: '100%',
        maxWidth: 1280,
        alignSelf: 'center',
        paddingHorizontal: 24,
        height: 64,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 16,
    },
    left: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    brand: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    logoCircle: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
    },
    brandText: {
        fontSize: 20,
        fontWeight: '700',
        letterSpacing: -0.3,
    },
    locationPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        borderRadius: 9999,
        paddingHorizontal: 12,
        paddingVertical: 6,
        maxWidth: 190,
    },
    locationText: {
        fontSize: 11.5,
        fontWeight: '600',
    },
    center: {
        flex: 1,
        maxWidth: 420,
    },
    searchBox: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        borderRadius: 9999,
        borderWidth: 1,
        paddingLeft: 14,
        paddingRight: 8,
        height: 40,
    },
    searchInput: {
        flex: 1,
        fontSize: 13,
        height: '100%',
    },
    inlineFilterBtn: {
        width: 28,
        height: 28,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
    },
    right: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    navLink: {
        borderRadius: 9999,
        paddingHorizontal: 12,
        paddingVertical: 6,
    },
    navLinkText: {
        fontSize: 13,
        fontWeight: '600',
    },
    chatLabelRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
    },
    countChip: {
        minWidth: 18,
        height: 18,
        borderRadius: 9,
        paddingHorizontal: 5,
        alignItems: 'center',
        justifyContent: 'center',
    },
    countChipText: {
        color: '#FFFFFF',
        fontSize: 10,
        fontWeight: '700',
    },
    bellBtn: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
    },
    dot: {
        position: 'absolute',
        top: 7,
        right: 8,
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    postBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        borderRadius: 9999,
        paddingHorizontal: 16,
        paddingVertical: 8,
    },
    postBtnText: {
        color: '#FFFFFF',
        fontSize: 12.5,
        fontWeight: '700',
    },
    accountPill: {
        borderRadius: 9999,
        paddingHorizontal: 13,
        paddingVertical: 7,
    },
    accountText: {
        fontSize: 12.5,
        fontWeight: '600',
    },
});
