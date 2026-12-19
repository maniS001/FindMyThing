import { useState, useCallback, useRef } from 'react';
import {
    View, Text, StyleSheet, FlatList, TouchableOpacity,
    ActivityIndicator, Modal, KeyboardAvoidingView, Platform, Alert
} from 'react-native';
import AppTextInput from '../../components/AppTextInput';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Plus, FileText, X, Users, ChevronRight, Trash2 } from 'lucide-react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { API_URL } from '../../constants/api';
import { showAlert } from '../../utils/alert';

export default function OrganizationsScreen() {
    const { colors } = useTheme();
    const { token, user } = useAuth();
    const router = useRouter();

    const [orgs, setOrgs] = useState<any[]>([]);
    const [myComms, setMyComms] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);

    // Create Org Modal
    const [createModalVisible, setCreateModalVisible] = useState(false);
    const [creating, setCreating] = useState(false);
    const [newOrgName, setNewOrgName] = useState('');

    // Add Community to Org Modal
    const [addCommModalVisible, setAddCommModalVisible] = useState(false);
    const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
    const [addingComm, setAddingComm] = useState(false);
    const navLockRef = useRef(false);

    const handleOpenCommunity = useCallback((commId: string) => {
        if (navLockRef.current) return;
        navLockRef.current = true;
        router.push(`/account/community/${commId}` as any);
        setTimeout(() => { navLockRef.current = false; }, 800);
    }, [router]);

    useFocusEffect(
        useCallback(() => {
            navLockRef.current = false;
            if (!token) {
                setLoading(false);
                return;
            }
            fetchOrgs();
            fetchMyComms();
        }, [token])
    );

    const fetchOrgs = async () => {
        if (!token) return;
        setLoading(true);
        try {
            const res = await fetch(`${API_URL}/users/me/orgs`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            if (!res.ok) throw new Error(`Server ${res.status}`);
            const data = await res.json();
            setOrgs(Array.isArray(data) ? data : []);
        } catch (e: any) {
            console.log('Fetch orgs error:', e.message);
            setOrgs([]);
        } finally {
            setLoading(false);
        }
    };

    const fetchMyComms = async () => {
        if (!token) return;
        try {
            const res = await fetch(`${API_URL}/users/me/communities`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            if (!res.ok) return;
            const data = await res.json();
            setMyComms(Array.isArray(data) ? data : []);
        } catch (e) {}
    };

    const handleCreate = async () => {
        if (!newOrgName.trim()) { showAlert('Required', 'Enter a name.'); return; }
        setCreating(true);
        try {
            const res = await fetch(`${API_URL}/orgs`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ name: newOrgName.trim() })
            });
            const text = await res.text();
            if (!res.ok) {
                let msg = 'Failed'; try { msg = JSON.parse(text).error; } catch {}
                throw new Error(msg);
            }
            setNewOrgName(''); setCreateModalVisible(false);
            fetchOrgs();
            showAlert('Success', 'Organization created!');
        } catch (e: any) {
            showAlert('Error', e.message);
        } finally {
            setCreating(false);
        }
    };

    const handleAddCommunity = async (commId: string) => {
        if (!selectedOrgId) return;
        setAddingComm(true);
        try {
            const res = await fetch(`${API_URL}/orgs/${selectedOrgId}/communities/${commId}`, {
                method: 'PATCH',
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed');
            setAddCommModalVisible(false);
            fetchOrgs();
            fetchMyComms();
            showAlert('Success', 'Community added to organization!');
        } catch (e: any) {
            showAlert('Error', e.message);
        } finally {
            setAddingComm(false);
        }
    };

    const performRemoveCommunity = async (orgId: string, commId: string) => {
        try {
            const res = await fetch(`${API_URL}/orgs/${orgId}/communities/${commId}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to remove community');
            fetchOrgs();
            fetchMyComms();
            showAlert('Removed', 'Community removed from organization.');
        } catch (e: any) {
            showAlert('Error', e.message);
        }
    };

    const handleRemoveCommunity = (orgId: string, commId: string, commName: string) => {
        if (Platform.OS === 'web') {
            if (typeof window !== 'undefined' && window.confirm(`Remove "${commName}" from this organization?`)) {
                performRemoveCommunity(orgId, commId);
            }
            return;
        }
        Alert.alert(
            'Remove Community',
            `Remove "${commName}" from this organization?`,
            [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Remove', style: 'destructive', onPress: () => performRemoveCommunity(orgId, commId) }
            ]
        );
    };

    const performDeleteOrg = async (orgId: string) => {
        try {
            const res = await fetch(`${API_URL}/orgs/${orgId}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` }
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to delete organization');
            fetchOrgs();
            fetchMyComms();
            showAlert('Deleted', 'Organization deleted successfully. Linked communities were preserved.');
        } catch (e: any) {
            showAlert('Error', e.message);
        }
    };

    const handleDeleteOrg = (orgId: string, orgName: string) => {
        if (Platform.OS === 'web') {
            if (typeof window !== 'undefined' && window.confirm(`Delete organization "${orgName}"? Communities inside it will be kept as standalone communities.`)) {
                performDeleteOrg(orgId);
            }
            return;
        }
        Alert.alert(
            'Delete Organization',
            `Delete "${orgName}"? Its communities will remain intact as standalone communities.`,
            [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Delete', style: 'destructive', onPress: () => performDeleteOrg(orgId) }
            ]
        );
    };

    // Approved communities I belong to (unlinked vs already linked to an org)
    const approvedMyComms = myComms.filter(c => {
        if (!user?.id || !Array.isArray(c.members)) return true;
        const m = c.members.find((mem: any) => mem.userId === user.id);
        return !m || m.role !== 'PENDING';
    });
    const eligibleComms = approvedMyComms.filter(c => !c.organizationId);
    const linkedElsewhereComms = approvedMyComms.filter(c => Boolean(c.organizationId));

    const renderOrg = ({ item }: { item: any }) => {
        const isOrgAdmin = item.isAdmin !== undefined
            ? Boolean(item.isAdmin)
            : (Array.isArray(item.admins) ? item.admins.some((a: any) => a.userId === user?.id) : true);

        return (
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <View style={styles.cardHeader}>
                    <FileText size={22} color={colors.primary} />
                    <View style={{ marginLeft: 12, flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={[styles.orgName, { color: colors.text }]}>{item.name}</Text>
                            <View style={{ backgroundColor: isOrgAdmin ? colors.primary + '18' : colors.border, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 }}>
                                <Text style={{ fontSize: 10, fontWeight: '700', color: isOrgAdmin ? colors.primary : colors.textSecondary }}>
                                    {isOrgAdmin ? 'ADMIN' : 'MEMBER'}
                                </Text>
                            </View>
                        </View>
                        <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                            {item.communities?.length || 0} communities
                        </Text>
                    </View>
                    {isOrgAdmin && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <TouchableOpacity
                                style={[styles.iconBtn, { backgroundColor: colors.primary + '15' }]}
                                onPress={() => { fetchMyComms(); setSelectedOrgId(item.id); setAddCommModalVisible(true); }}
                            >
                                <Plus size={16} color={colors.primary} />
                            </TouchableOpacity>
                            <TouchableOpacity
                                style={[styles.iconBtn, { backgroundColor: (colors.error || '#EF4444') + '15' }]}
                                onPress={() => handleDeleteOrg(item.id, item.name)}
                            >
                                <Trash2 size={16} color={colors.error || '#EF4444'} />
                            </TouchableOpacity>
                        </View>
                    )}
                </View>
                {item.communities?.length > 0 && (
                    <View style={{ marginTop: 10, gap: 6 }}>
                        {item.communities.map((c: any) => (
                            <View key={c.id} style={[styles.commChip, { backgroundColor: colors.background, borderColor: colors.border }]}>
                                <TouchableOpacity
                                    style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}
                                    onPress={() => handleOpenCommunity(c.id)}
                                >
                                    <Users size={12} color={colors.primary} />
                                    <Text style={{ color: colors.text, fontSize: 13, fontWeight: '500', marginLeft: 6, flex: 1 }}>{c.name}</Text>
                                    <ChevronRight size={14} color={colors.textSecondary} />
                                </TouchableOpacity>
                                {isOrgAdmin && (
                                    <TouchableOpacity
                                        onPress={() => handleRemoveCommunity(item.id, c.id, c.name)}
                                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                        style={{ paddingLeft: 10, marginLeft: 6, borderLeftWidth: 1, borderLeftColor: colors.border }}
                                    >
                                        <X size={14} color={colors.error || '#EF4444'} />
                                    </TouchableOpacity>
                                )}
                            </View>
                        ))}
                    </View>
                )}
            </View>
        );
    };

    if (!token || !user) {
        return (
            <SafeAreaView style={[styles.container, { backgroundColor: colors.background, justifyContent: 'center', alignItems: 'center', padding: 28, gap: 14 }]}>
                <Users size={48} color={colors.primary} />
                <Text style={{ color: colors.text, fontSize: 18, fontWeight: '700', textAlign: 'center' }}>Login to Use Organizations</Text>
                <Text style={{ color: colors.textSecondary, fontSize: 14, textAlign: 'center' }}>
                    Sign in to create organizations and link communities.
                </Text>
                <TouchableOpacity
                    style={{ backgroundColor: colors.primary, paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12 }}
                    onPress={() => router.push({ pathname: '/auth/login', params: { redirect: '/account/organizations' } } as never)}
                >
                    <Text style={{ color: '#FFF', fontSize: 15, fontWeight: '700' }}>Login to Continue</Text>
                </TouchableOpacity>
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>

            {/* Create Org Modal */}
            <Modal visible={createModalVisible} transparent animationType="slide" onRequestClose={() => setCreateModalVisible(false)}>
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
                    <View style={styles.modalOverlay}>
                        <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
                            <View style={styles.modalHeader}>
                                <Text style={[styles.modalTitle, { color: colors.text }]}>Create Organization</Text>
                                <TouchableOpacity onPress={() => setCreateModalVisible(false)}>
                                    <X size={20} color={colors.textSecondary} />
                                </TouchableOpacity>
                            </View>
                            <Text style={[styles.modalSub, { color: colors.textSecondary }]}>
                                Organizations group multiple communities. You can add your communities to it.
                            </Text>
                            <AppTextInput
                                bordered
                                style={[styles.input, { color: colors.text, backgroundColor: colors.background }]}
                                placeholder="Organization Name *"
                                value={newOrgName}
                                onChangeText={setNewOrgName}
                                autoFocus
                                returnKeyType="done"
                                onSubmitEditing={handleCreate}
                            />
                            <View style={styles.btnRow}>
                                <TouchableOpacity style={[styles.btn, { backgroundColor: colors.border, flex: 1 }]} onPress={() => { setCreateModalVisible(false); setNewOrgName(''); }}>
                                    <Text style={{ color: colors.text, textAlign: 'center' }}>Cancel</Text>
                                </TouchableOpacity>
                                <TouchableOpacity style={[styles.btn, { backgroundColor: colors.primary, flex: 1 }]} onPress={handleCreate} disabled={creating}>
                                    <Text style={{ color: 'white', textAlign: 'center', fontWeight: '600' }}>{creating ? 'Creating...' : 'Create'}</Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </View>
                </KeyboardAvoidingView>
            </Modal>

            {/* Add Community to Org Modal */}
            <Modal visible={addCommModalVisible} transparent animationType="slide" onRequestClose={() => setAddCommModalVisible(false)}>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalContent, { backgroundColor: colors.surface }]}>
                        <View style={styles.modalHeader}>
                            <Text style={[styles.modalTitle, { color: colors.text }]}>Add Community</Text>
                            <TouchableOpacity onPress={() => setAddCommModalVisible(false)}>
                                <X size={20} color={colors.textSecondary} />
                            </TouchableOpacity>
                        </View>
                        <Text style={[styles.modalSub, { color: colors.textSecondary }]}>
                            Select one of your communities to add to this organization.
                        </Text>
                        {eligibleComms.length === 0 ? (
                            <Text style={{ color: colors.textSecondary, textAlign: 'center', padding: 16 }}>
                                No unassigned communities available. Each community can belong to one organization at a time.
                            </Text>
                        ) : (
                            eligibleComms.map(c => (
                                <TouchableOpacity
                                    key={c.id}
                                    style={[styles.commOption, { borderColor: colors.border, backgroundColor: colors.background }]}
                                    onPress={() => handleAddCommunity(c.id)}
                                    disabled={addingComm}
                                >
                                    <Users size={16} color={colors.primary} />
                                    <Text style={[styles.commOptionText, { color: colors.text }]}>{c.name}</Text>
                                    {addingComm && <ActivityIndicator size="small" color={colors.primary} />}
                                </TouchableOpacity>
                            ))
                        )}
                        {linkedElsewhereComms.length > 0 && (
                            <View style={{ marginTop: 8, gap: 6 }}>
                                <Text style={{ fontSize: 12, fontWeight: '600', color: colors.textSecondary }}>
                                    Already Assigned to an Organization:
                                </Text>
                                {linkedElsewhereComms.map(c => (
                                    <View
                                        key={c.id}
                                        style={[styles.commOption, { borderColor: colors.border, backgroundColor: colors.background, opacity: 0.6, marginBottom: 2 }]}
                                    >
                                        <Users size={15} color={colors.textSecondary} />
                                        <Text style={[styles.commOptionText, { color: colors.textSecondary }]}>
                                            {c.name} {c.organization?.name ? `(${c.organization.name})` : ''}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                        )}
                        <TouchableOpacity style={[styles.btn, { backgroundColor: colors.border, marginTop: 12 }]} onPress={() => setAddCommModalVisible(false)}>
                            <Text style={{ color: colors.text, textAlign: 'center' }}>Close</Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </Modal>

            {loading ? (
                <ActivityIndicator style={{ marginTop: 40 }} color={colors.primary} size="large" />
            ) : (
                <>
                    <FlatList
                        data={orgs}
                        renderItem={renderOrg}
                        keyExtractor={item => item.id}
                        contentContainerStyle={styles.list}
                        keyboardShouldPersistTaps="handled"
                        ListEmptyComponent={
                            <View style={styles.empty}>
                                <FileText size={52} color={colors.textSecondary} />
                                <Text style={[styles.emptyTitle, { color: colors.text }]}>No Organizations</Text>
                                <Text style={[styles.emptyText, { color: colors.textSecondary }]}>Create an organization to group your communities together.</Text>
                            </View>
                        }
                    />
                    <View style={styles.fab}>
                        <TouchableOpacity style={[styles.fabBtn, { backgroundColor: colors.primary }]} onPress={() => setCreateModalVisible(true)}>
                            <Plus size={20} color="white" />
                            <Text style={{ color: 'white', fontWeight: '700', marginLeft: 8, fontSize: 15 }}>Create Organization</Text>
                        </TouchableOpacity>
                    </View>
                </>
            )}
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1 },
    list: { padding: 16, paddingBottom: 100, maxWidth: 840, width: '100%', alignSelf: 'center' },
    card: {
        padding: 15,
        borderRadius: 20,
        borderWidth: 1,
        marginBottom: 12,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.05,
        shadowRadius: 16,
        elevation: 2,
    },
    cardHeader: { flexDirection: 'row', alignItems: 'center' },
    orgName: { fontSize: 15, fontWeight: '700' },
    subtitle: { fontSize: 11.5, marginTop: 3 },
    iconBtn: { padding: 8, borderRadius: 12 },
    commChip: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 9999,
        borderWidth: 1,
    },
    commOption: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 12,
        borderRadius: 14,
        borderWidth: 1,
        marginBottom: 8,
        gap: 10,
    },
    commOptionText: { fontSize: 13.5, flex: 1, fontWeight: '500' },
    fab: { position: 'absolute', bottom: 24, left: 16, right: 16, maxWidth: 840, alignSelf: 'center' },
    fabBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', padding: 14, borderRadius: 9999, shadowColor: '#2563EB', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 12, elevation: 4 },
    input: { height: 46, borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, marginBottom: 12, fontSize: 13.5 },
    btnRow: { flexDirection: 'row', gap: 12, marginTop: 4 },
    btn: { paddingVertical: 11, borderRadius: 9999 },
    modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
    modalContent: { padding: 24, borderTopLeftRadius: 24, borderTopRightRadius: 24, width: '100%', maxWidth: 600, alignSelf: 'center' },
    modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
    modalTitle: { fontSize: 20, fontWeight: 'bold' },
    modalSub: { fontSize: 13, marginBottom: 16, lineHeight: 19 },
    empty: { alignItems: 'center', paddingTop: 70, gap: 12 },
    emptyTitle: { fontSize: 18, fontWeight: '700' },
    emptyText: { fontSize: 13, textAlign: 'center', lineHeight: 20 },
});
