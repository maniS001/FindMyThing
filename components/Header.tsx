import AsyncStorage from '@react-native-async-storage/async-storage';
import { usePathname, useRouter } from 'expo-router';
import { ArrowLeft, Bell, BookOpen, Building2, FileText, HelpCircle, Info, Menu, MessageCircle, Phone, Settings, Shield, User, Users } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { API_URL } from '../constants/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';

interface MenuItem {
    icon: React.ReactNode;
    label: string;
    route: string;
}

export default function Header({ forceShow = false }: { forceShow?: boolean } = {}) {
    const router = useRouter();
    const pathname = usePathname();
    const { colors } = useTheme();
    const { token, user } = useAuth();
    const [menuVisible, setMenuVisible] = useState(false);
    const [unreadCount, setUnreadCount] = useState(0);

    // Fetch unread count on mount and when pathname/auth changes
    useEffect(() => {
        if (!token) {
            setUnreadCount(0);
            return;
        }
        fetchUnreadCount();
        // Poll every 30 seconds for updates
        const interval = setInterval(fetchUnreadCount, 30000);
        return () => clearInterval(interval);
    }, [pathname, token]);

    const fetchUnreadCount = async () => {
        try {
            const activeToken = token || (await AsyncStorage.getItem('token'));
            if (!activeToken) {
                setUnreadCount(0);
                return;
            }

            const response = await fetch(`${API_URL}/notifications/unread-count`, {
                headers: { 'Authorization': `Bearer ${activeToken}` },
            });

            if (response.ok) {
                const data = await response.json();
                setUnreadCount(data.count);
            }
        } catch (error) {
            console.error('Failed to fetch unread count:', error);
        }
    };

    const isLoggedIn = Boolean(token && user);

    const handleAccountPress = () => {
        if (!isLoggedIn) {
            router.push('/auth/login' as never);
            return;
        }
        if (pathname !== '/account') {
            router.push('/account' as never);
        }
    };

    const authRequiredRoutes = ['/account', '/chat', '/calls', '/account/communities', '/account/organizations'];

    const menuItems: MenuItem[] = [
        { icon: <User size={20} color={colors.text} />, label: isLoggedIn ? 'Account Details' : 'Login / Account', route: '/account' },
        { icon: <Settings size={20} color={colors.text} />, label: 'Settings', route: '/settings' },
        { icon: <MessageCircle size={20} color={colors.text} />, label: 'Messages', route: '/chat' },
        { icon: <Phone size={20} color={colors.text} />, label: 'Call History', route: '/calls' },
        { icon: <Users size={20} color={colors.text} />, label: 'Communities', route: '/account/communities' },
        { icon: <Building2 size={20} color={colors.text} />, label: 'Organizations', route: '/account/organizations' },
        { icon: <BookOpen size={20} color={colors.text} />, label: 'App Manual', route: '/manual' },
        { icon: <HelpCircle size={20} color={colors.text} />, label: 'Help & Support', route: '/help' },
        { icon: <Shield size={20} color={colors.text} />, label: 'Privacy Policy', route: '/privacy' },
        { icon: <FileText size={20} color={colors.text} />, label: 'Terms of Service', route: '/terms' },
        { icon: <Info size={20} color={colors.text} />, label: 'About Us', route: '/about' },
    ];

    const goHome = () => {
        if (Platform.OS === 'web') {
            try {
                router.navigate('/' as never);
            } catch {
                try { router.replace('/'); } catch {}
            }
            if (typeof window !== 'undefined') {
                setTimeout(() => {
                    if (window.location.pathname !== '/') {
                        window.location.assign('/');
                    }
                }, 120);
            }
            return;
        }
        try {
            if (router.canDismiss()) {
                router.dismissAll();
            }
        } catch {}
        router.replace('/');
    };

    const handleBackPress = () => {
        if (router.canGoBack()) {
            router.back();
        } else {
            goHome();
        }
    };

    const handleMenuItemPress = (route: string) => {
        setMenuVisible(false);
        if (!isLoggedIn && authRequiredRoutes.includes(route)) {
            router.push({ pathname: '/auth/login', params: { redirect: route === '/account' ? '/' : route } } as never);
            return;
        }
        if (pathname !== route) {
            router.push(route as never);
        }
    };

    const hideHeaderRoutes = ['/', '/map', '/auth/login', '/onboarding', '/account', '/settings', '/about', '/notifications', '/success', '/founder/complaints', '/founder/complaint-detail', '/founder/report', '/victim/search', '/chat', '/manual', '/help', '/privacy', '/terms'];
    if (hideHeaderRoutes.includes(pathname) || pathname.startsWith('/victim/claim/')) return null;

    const customPageTitle =
        pathname === '/calls'
            ? 'Call History'
            : pathname === '/chat'
                ? 'Messages'
                : null;

    return (
        <SafeAreaView edges={['top']} style={{ backgroundColor: colors.headerBackground }}>

            <View style={[styles.header, { backgroundColor: colors.headerBackground, borderBottomColor: colors.border }]}>
                <View style={styles.leftSection}>
                    {pathname !== '/' && (
                        <>
                            {pathname !== '/' && pathname !== '/account' && pathname !== '/settings' && pathname !== '/about' && pathname !== '/notifications' && (
                                <TouchableOpacity
                                    onPress={handleBackPress}
                                    style={[styles.iconButton, { backgroundColor: colors.surface, shadowColor: '#0F172A', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2 }, Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : undefined]}
                                    activeOpacity={0.7}
                                >
                                    <ArrowLeft size={20} color={colors.headerText} />
                                </TouchableOpacity>
                            )}
                            {customPageTitle ? (
                                <Text style={[styles.logo, styles.pageTitle, { color: colors.headerText }]} numberOfLines={1}>
                                    {customPageTitle}
                                </Text>
                            ) : (
                                <TouchableOpacity
                                    onPress={goHome}
                                    activeOpacity={0.7}
                                    style={Platform.OS === 'web' ? ({ cursor: 'pointer' } as any) : undefined}
                                >
                                    <Text style={[styles.logo, { color: colors.headerText }]}>FindMyThing</Text>
                                </TouchableOpacity>
                            )}
                        </>
                    )}
                </View>

                <View style={styles.actions}>
                    <TouchableOpacity
                        onPress={handleAccountPress}
                        style={[styles.iconButton, { backgroundColor: colors.surface, shadowColor: '#0F172A', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2 }]}
                        activeOpacity={0.7}
                    >
                        <User size={19} color={colors.headerText} />
                    </TouchableOpacity>

                    {/* Notification Button */}
                    <TouchableOpacity
                        onPress={() => {
                            if (!isLoggedIn) {
                                router.push({ pathname: '/auth/login', params: { redirect: '/notifications', hint: 'Sign in to view your notifications' } } as never);
                                return;
                            }
                            if (pathname !== '/notifications') {
                                router.push('/notifications' as never);
                                setUnreadCount(0); // Reset count when navigating to notifications
                            }
                        }}
                        style={[styles.iconButton, { backgroundColor: colors.surface, shadowColor: '#0F172A', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2 }]}
                        activeOpacity={0.7}
                    >
                        <Bell size={19} color={colors.headerText} />
                        {unreadCount > 0 && (
                            <View style={styles.badge}>
                                <Text style={styles.badgeText}>
                                    {unreadCount > 99 ? '99+' : unreadCount}
                                </Text>
                            </View>
                        )}
                    </TouchableOpacity>

                    {/* Menu Button */}
                    <TouchableOpacity
                        onPress={() => setMenuVisible(true)}
                        style={[styles.iconButton, { backgroundColor: colors.surface, shadowColor: '#0F172A', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2 }]}
                        activeOpacity={0.7}
                    >
                        <Menu size={19} color={colors.headerText} />
                    </TouchableOpacity>
                </View>

                {/* Dropdown Menu Modal */}
                <Modal
                    visible={menuVisible}
                    transparent
                    animationType="fade"
                    onRequestClose={() => setMenuVisible(false)}
                >
                    <TouchableOpacity
                        style={styles.modalOverlay}
                        activeOpacity={1}
                        onPress={() => setMenuVisible(false)}
                    >
                        <View style={[styles.menuContainer, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            {menuItems.map((item, index) => (
                                <TouchableOpacity
                                    key={index}
                                    style={[
                                        styles.menuItem,
                                        { borderBottomColor: colors.border },
                                        index === menuItems.length - 1 && styles.lastMenuItem
                                    ]}
                                    onPress={() => handleMenuItemPress(item.route)}
                                    activeOpacity={0.7}
                                >
                                    <View style={styles.menuItemIcon}>{item.icon}</View>
                                    <Text style={[styles.menuItemText, { color: colors.text }]}>
                                        {item.label}
                                    </Text>
                                </TouchableOpacity>
                            ))}
                        </View>
                    </TouchableOpacity>
                </Modal>
            </View>

        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: 1,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 3,
        elevation: 2,
    },
    logo: {
        fontSize: 24,
        fontWeight: '800',
        letterSpacing: -0.5,
    },
    pageTitle: {
        fontSize: 20,
    },
    leftSection: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
    },
    backButton: {
        padding: 4,
        marginLeft: -4,
    },
    actions: {
        flexDirection: 'row',
        gap: 12,
    },
    iconButton: {
        width: 40,
        height: 40,
        borderRadius: 20,
        justifyContent: 'center',
        alignItems: 'center',
    },
    badge: {
        position: 'absolute',
        top: -4,
        right: -4,
        backgroundColor: '#EF4444',
        borderRadius: 10,
        minWidth: 20,
        height: 20,
        paddingHorizontal: 4,
        justifyContent: 'center',
        alignItems: 'center',
        borderWidth: 2,
        borderColor: 'white',
    },
    badgeText: {
        color: 'white',
        fontSize: 11,
        fontWeight: '700',
    },
    modalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(0, 0, 0, 0.5)',
        justifyContent: 'flex-start',
        alignItems: 'flex-end',
        paddingTop: 70,
        paddingRight: 20,
    },
    menuContainer: {
        borderRadius: 12,
        borderWidth: 1,
        minWidth: 200,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.15,
        shadowRadius: 8,
        elevation: 5,
        overflow: 'hidden',
    },
    menuItem: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 16,
        borderBottomWidth: 1,
    },
    lastMenuItem: {
        borderBottomWidth: 0,
    },
    menuItemIcon: {
        marginRight: 12,
    },
    menuItemText: {
        fontSize: 16,
        fontWeight: '500',
    },
});
