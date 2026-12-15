import { usePathname, useRouter } from 'expo-router';
import {
    Bell,
    BookOpen,
    Building2,
    FileText,
    HelpCircle,
    Info,
    MessageCircle,
    Moon,
    Phone,
    Settings,
    Shield,
    Sun,
    User,
    Users,
    X,
} from 'lucide-react-native';
import React from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';

interface AppMenuModalProps {
    visible: boolean;
    onClose: () => void;
}

export default function AppMenuModal({ visible, onClose }: AppMenuModalProps) {
    const router = useRouter();
    const pathname = usePathname();
    const { colors, theme, toggleTheme } = useTheme();
    const { token, user } = useAuth();
    const isLoggedIn = Boolean(token && user);

    const items = [
        { icon: <User size={19} color={colors.primary} />, label: isLoggedIn ? 'Profile & Account' : 'Log In / Register', route: '/account', authRequired: true },
        { icon: <Bell size={19} color={colors.bounty} />, label: 'Notifications', route: '/notifications', authRequired: true },
        { icon: <MessageCircle size={19} color={colors.primary} />, label: 'Messages', route: '/chat', authRequired: true },
        { icon: <Phone size={19} color={colors.secondary} />, label: 'Call History', route: '/calls', authRequired: true },
        { icon: <Users size={19} color={colors.primary} />, label: 'Communities', route: '/account/communities', authRequired: true },
        { icon: <Building2 size={19} color={colors.primary} />, label: 'Organizations', route: '/account/organizations', authRequired: true },
        { icon: <Settings size={19} color={colors.text} />, label: 'Settings', route: '/settings', authRequired: false },
        { icon: <HelpCircle size={19} color={colors.primary} />, label: 'Help & Support', route: '/help', authRequired: false },
        { icon: <BookOpen size={19} color={colors.text} />, label: 'App Manual', route: '/manual', authRequired: false },
        { icon: <Shield size={19} color={colors.secondary} />, label: 'Privacy Policy', route: '/privacy', authRequired: false },
        { icon: <FileText size={19} color={colors.textSecondary} />, label: 'Terms of Service', route: '/terms', authRequired: false },
        { icon: <Info size={19} color={colors.textSecondary} />, label: 'About Us', route: '/about', authRequired: false },
    ];

    const handleNavigate = (route: string, authRequired: boolean) => {
        onClose();
        if (!isLoggedIn && authRequired) {
            router.push({ pathname: '/auth/login', params: { redirect: route === '/account' ? '/' : route } } as never);
            return;
        }
        if (pathname !== route) {
            router.push(route as never);
        }
    };

    return (
        <Modal
            visible={visible}
            transparent
            animationType="fade"
            onRequestClose={onClose}
        >
            <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
                <TouchableOpacity
                    activeOpacity={1}
                    onPress={(e) => e.stopPropagation()}
                    style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
                >
                    <View style={[styles.header, { borderBottomColor: colors.border }]}>
                        <Text style={[styles.title, { color: colors.text }]}>Menu</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <TouchableOpacity
                                onPress={toggleTheme}
                                style={[styles.themeChip, { backgroundColor: colors.surfaceContainer }]}
                            >
                                {theme === 'light' ? (
                                    <Sun size={15} color={colors.bounty} />
                                ) : (
                                    <Moon size={15} color={colors.primary} />
                                )}
                                <Text style={{ color: colors.text, fontSize: 12, fontWeight: '600' }}>
                                    {theme === 'light' ? 'Light' : 'Dark'}
                                </Text>
                            </TouchableOpacity>
                            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
                                <X size={19} color={colors.textSecondary} />
                            </TouchableOpacity>
                        </View>
                    </View>

                    <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 480 }}>
                        {items.map((item, idx) => (
                            <TouchableOpacity
                                key={item.route}
                                activeOpacity={0.75}
                                onPress={() => handleNavigate(item.route, item.authRequired)}
                                style={[
                                    styles.row,
                                    { borderBottomColor: colors.border },
                                    idx === items.length - 1 && { borderBottomWidth: 0 },
                                ]}
                            >
                                <View style={[styles.iconCircle, { backgroundColor: colors.surfaceLow }]}>
                                    {item.icon}
                                </View>
                                <Text style={[styles.label, { color: colors.text }]}>{item.label}</Text>
                            </TouchableOpacity>
                        ))}
                    </ScrollView>
                </TouchableOpacity>
            </TouchableOpacity>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(15, 23, 42, 0.45)',
        justifyContent: 'flex-start',
        alignItems: 'flex-end',
        paddingTop: 64,
        paddingRight: 16,
        paddingLeft: 16,
    },
    card: {
        width: 270,
        borderRadius: 20,
        borderWidth: 1,
        overflow: 'hidden',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.16,
        shadowRadius: 28,
        elevation: 10,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: 1,
    },
    title: {
        fontSize: 16,
        fontWeight: '700',
    },
    themeChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        borderRadius: 9999,
        paddingHorizontal: 10,
        paddingVertical: 5,
    },
    closeBtn: {
        padding: 4,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: 1,
    },
    iconCircle: {
        width: 32,
        height: 32,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
    },
    label: {
        fontSize: 14.5,
        fontWeight: '600',
    },
});
