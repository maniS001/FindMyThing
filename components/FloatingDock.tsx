import { usePathname, useRouter } from 'expo-router';
import { Home, Map as MapIcon, Menu, PlusCircle, User } from 'lucide-react-native';
import { useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import AppMenuModal from './AppMenuModal';

export type DockTab = 'home' | 'map' | 'post' | 'account' | 'chat' | 'profile' | 'menu';

interface FloatingDockProps {
    activeTab: DockTab;
    onPostPress?: () => void;
    unreadMessages?: number;
}

export default function FloatingDock({ activeTab, onPostPress }: FloatingDockProps) {
    const router = useRouter();
    const pathname = usePathname();
    const { width } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const { colors } = useTheme();
    const { token, user } = useAuth();
    const [menuVisible, setMenuVisible] = useState(false);

    const isDesktopWeb = Platform.OS === 'web' && width >= 960;
    if (isDesktopWeb) return null;

    const isLoggedIn = Boolean(token && user);
    const accountActive = activeTab === 'account' || activeTab === 'profile';

    const goProtected = (route: string) => {
        if (!isLoggedIn) {
            router.push({ pathname: '/auth/login', params: { redirect: route } } as never);
            return;
        }
        if (pathname !== route) router.push(route as never);
    };

    const dockWidth = Math.min(376, Math.max(304, width - 24));
    const bottomOffset = Math.max(12, insets.bottom + 8);

    return (
        <>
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
                        onPress={() => goProtected('/account')}
                    >
                        <User size={20} color={accountActive ? colors.primary : colors.textSecondary} strokeWidth={accountActive ? 2.4 : 2} />
                        <Text style={[styles.label, { color: accountActive ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
                            Account
                        </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={styles.tab}
                        activeOpacity={0.75}
                        onPress={() => setMenuVisible(true)}
                    >
                        <Menu size={20} color={menuVisible || activeTab === 'menu' ? colors.primary : colors.textSecondary} strokeWidth={menuVisible ? 2.4 : 2} />
                        <Text style={[styles.label, { color: menuVisible || activeTab === 'menu' ? colors.primary : colors.textSecondary }]} numberOfLines={1}>
                            Menu
                        </Text>
                    </TouchableOpacity>
                </View>
            </View>

            <AppMenuModal visible={menuVisible} onClose={() => setMenuVisible(false)} />
        </>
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
});
