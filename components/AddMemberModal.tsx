import React, { useState } from 'react';
import {
    ActivityIndicator,
    Alert,
    FlatList,
    KeyboardAvoidingView,
    Linking,
    Modal,
    Platform,
    ScrollView,
    Share,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { CheckCircle, ChevronDown, Share2, Users, X } from 'lucide-react-native';
import * as Contacts from 'expo-contacts';
import * as SMS from 'expo-sms';
import { API_URL, APP_WEB_URL } from '../constants/api';
import { useTheme } from '../contexts/ThemeContext';
import { showAlert } from '../utils/alert';
import { syncDeviceContactsToServer } from '../utils/contactsSync';
import AppTextInput from './AppTextInput';

interface AddMemberModalProps {
    visible: boolean;
    communityId: string | null;
    token: string | null;
    onClose: () => void;
    onMembersAdded?: () => void;
}

const COUNTRIES = [
    { code: '+91', country: 'India', flag: '🇮🇳' },
    { code: '+1', country: 'USA/Canada', flag: '🇺🇸' },
    { code: '+44', country: 'UK', flag: '🇬🇧' },
    { code: '+61', country: 'Australia', flag: '🇦🇺' },
    { code: '+971', country: 'UAE', flag: '🇦🇪' },
    { code: '+65', country: 'Singapore', flag: '🇸🇬' },
];

/**
 * Reusable modal to add members to a community by phone number,
 * phonebook contact picker (native + web), WhatsApp/SMS invite, or shareable link.
 */
export default function AddMemberModal({
    visible,
    communityId,
    token,
    onClose,
    onMembersAdded,
}: AddMemberModalProps) {
    const { colors } = useTheme();
    const [memberIdentifier, setMemberIdentifier] = useState('');
    const [addingMember, setAddingMember] = useState(false);
    const [selectedCountry, setSelectedCountry] = useState(COUNTRIES[0]);
    const [showCountryPicker, setShowCountryPicker] = useState(false);
    const [missingUsers, setMissingUsers] = useState<string[]>([]);

    const [contactModalVisible, setContactModalVisible] = useState(false);
    const [contactSearchQuery, setContactSearchQuery] = useState('');
    const [contactsList, setContactsList] = useState<Contacts.Contact[]>([]);
    const [selectedContacts, setSelectedContacts] = useState<Set<string>>(new Set());
    const [loadingContacts, setLoadingContacts] = useState(false);

    const handleCloseAll = () => {
        setMissingUsers([]);
        setMemberIdentifier('');
        setSelectedContacts(new Set());
        onClose();
    };

    const handleAddMemberBulk = async (phones: string[]) => {
        if (!communityId || !token || phones.length === 0) return;
        setAddingMember(true);
        try {
            const res = await fetch(`${API_URL}/communities/${communityId}/members/bulk`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ identifiers: phones }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to add members');

            if (data.notFound && data.notFound.length > 0) {
                setMissingUsers(data.notFound);
            } else {
                handleCloseAll();
            }
            onMembersAdded?.();
            if (data.added && data.added.length > 0) {
                showAlert('Success', `Added ${data.added.length} members!`);
            } else if (!data.notFound || data.notFound.length === 0) {
                showAlert('Info', 'Selected users were already in the community.');
            }
        } catch (e: any) {
            showAlert('Error', e.message);
        } finally {
            setAddingMember(false);
        }
    };

    const handleManualAdd = () => {
        if (!memberIdentifier.trim()) return;
        const phone = (selectedCountry.code + memberIdentifier).replace(/\s+/g, '');
        handleAddMemberBulk([phone]);
    };

    const loadContacts = async () => {
        setLoadingContacts(true);
        try {
            if (Platform.OS === 'web') {
                const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
                if (nav?.contacts && typeof nav.contacts.select === 'function') {
                    const picked = await nav.contacts.select(['name', 'tel'], { multiple: true });
                    if (Array.isArray(picked) && picked.length > 0) {
                        const validContacts: Contacts.Contact[] = picked
                            .filter((c: any) => Array.isArray(c.tel) && c.tel.length > 0)
                            .map((c: any, idx: number) => ({
                                id: `web-${idx}`,
                                contactType: Contacts.ContactTypes.Person,
                                name: (Array.isArray(c.name) && c.name[0]) || c.tel[0],
                                phoneNumbers: c.tel.map((num: string, pIdx: number) => ({
                                    id: `p-${idx}-${pIdx}`,
                                    label: 'mobile',
                                    number: num,
                                })),
                            }));
                        if (validContacts.length > 0) {
                            setContactsList(validContacts);
                            setContactModalVisible(true);
                        } else {
                            showAlert('Info', 'No phone numbers found in selected contacts.');
                        }
                    }
                } else {
                    showAlert(
                        'Phonebook Not Supported in Browser',
                        'Your browser does not allow direct phonebook access. Please enter the phone number manually above or use "Share link to join".'
                    );
                }
                return;
            }

            let perm = await Contacts.getPermissionsAsync();
            if (perm.status !== 'granted') {
                perm = await Contacts.requestPermissionsAsync();
            }
            if (perm.status === 'granted') {
                if (token) {
                    syncDeviceContactsToServer(token, { requestPermission: false }).catch(() => {});
                }
                const { data } = await Contacts.getContactsAsync({ fields: [Contacts.Fields.PhoneNumbers] });
                const validContacts = data.filter(c => c.phoneNumbers && c.phoneNumbers.length > 0);
                if (validContacts.length > 0) {
                    setContactsList(validContacts);
                    setContactModalVisible(true);
                } else {
                    showAlert('Info', 'No contacts with phone numbers found.');
                }
            } else if (!perm.canAskAgain) {
                Alert.alert(
                    'Contacts Permission Required',
                    'Please enable Contacts permission in your device App Settings to pick members from your phonebook.',
                    [
                        { text: 'Cancel', style: 'cancel' },
                        { text: 'Open Settings', onPress: () => Linking.openSettings() },
                    ]
                );
            } else {
                showAlert('Permission Denied', 'Contacts permission was denied. You can also enter a phone number manually above.');
            }
        } catch (err: any) {
            console.log('Load contacts error:', err?.message);
            showAlert('Info', 'Unable to open phonebook on this device. Please enter the phone number manually above.');
        } finally {
            setLoadingContacts(false);
        }
    };

    const toggleContactSelection = (phone: string) => {
        const newSet = new Set(selectedContacts);
        if (newSet.has(phone)) newSet.delete(phone);
        else newSet.add(phone);
        setSelectedContacts(newSet);
    };

    const submitContacts = () => {
        const phones = Array.from(selectedContacts).map(p => p.replace(/[^0-9+]/g, ''));
        setContactModalVisible(false);
        setSelectedContacts(new Set());
        if (phones.length > 0) {
            handleAddMemberBulk(phones);
        }
    };

    const handleSendInviteWhatsApp = async () => {
        if (missingUsers.length === 0) return;
        const link = `${APP_WEB_URL}/join/${communityId}`;
        const message = `Hey! Join my community on FindMyThing to stay updated: ${link}`;
        let waUrl = `https://wa.me/?text=${encodeURIComponent(message)}`;
        if (missingUsers.length === 1) {
            let digits = missingUsers[0].replace(/[^0-9]/g, '');
            if (digits.length === 10) {
                digits = selectedCountry.code.replace(/[^0-9]/g, '') + digits;
            }
            if (digits) {
                waUrl = `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
            }
        }
        try {
            await Linking.openURL(waUrl);
            handleCloseAll();
        } catch {
            showAlert('Error', 'Could not open WhatsApp on this device.');
        }
    };

    const handleSendInviteSMS = async () => {
        const isAvailable = await SMS.isAvailableAsync();
        if (isAvailable && missingUsers.length > 0) {
            const link = `${APP_WEB_URL}/join/${communityId}`;
            await SMS.sendSMSAsync(
                missingUsers,
                `Hey! Join my community on FindMyThing to stay updated. Download the app here: ${link}`
            );
            handleCloseAll();
        } else {
            showAlert('Error', 'SMS is not available on this device');
        }
    };

    const handleShareLink = async () => {
        const link = `${APP_WEB_URL}/join/${communityId}`;
        try {
            await Share.share({
                message: `Join my community on FindMyThing: ${link}`,
                title: 'Share Community Invite Link',
            });
        } catch (e) {
            console.log(e);
        }
    };

    return (
        <>
            <Modal visible={visible} transparent animationType="slide" onRequestClose={handleCloseAll}>
                <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
                    <View style={styles.modalOverlay}>
                        <View style={[styles.modalContent, { backgroundColor: colors.surface, maxHeight: '80%' }]}>
                            <View style={styles.modalHeader}>
                                <Text style={[styles.modalTitle, { color: colors.text }]}>Add Members</Text>
                                <TouchableOpacity onPress={handleCloseAll}>
                                    <X size={20} color={colors.textSecondary} />
                                </TouchableOpacity>
                            </View>

                            {missingUsers.length > 0 ? (
                                <View style={{ paddingVertical: 20 }}>
                                    <Text style={{ color: colors.text, fontSize: 16, marginBottom: 12, fontWeight: 'bold' }}>
                                        {missingUsers.length} people are not on FindMyThing!
                                    </Text>
                                    <Text style={{ color: colors.textSecondary, marginBottom: 20, lineHeight: 22 }}>
                                        Send them an invite link so they can join the community automatically.
                                    </Text>
                                    <TouchableOpacity style={[styles.btn, { backgroundColor: '#25D366', marginBottom: 10 }]} onPress={handleSendInviteWhatsApp}>
                                        <Text style={{ color: 'white', textAlign: 'center', fontWeight: '600', fontSize: 16 }}>Send Invite via WhatsApp</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={[styles.btn, { backgroundColor: colors.primary, marginBottom: 10 }]} onPress={handleSendInviteSMS}>
                                        <Text style={{ color: 'white', textAlign: 'center', fontWeight: '600', fontSize: 16 }}>Send Invite via SMS</Text>
                                    </TouchableOpacity>
                                    <TouchableOpacity style={[styles.btn, { backgroundColor: colors.border }]} onPress={handleCloseAll}>
                                        <Text style={{ color: colors.text, textAlign: 'center', fontWeight: '600', fontSize: 16 }}>Skip</Text>
                                    </TouchableOpacity>
                                </View>
                            ) : (
                                <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 20 }}>
                                    <Text style={[styles.modalSub, { color: colors.textSecondary }]}>
                                        Add members manually or generate an invite link.
                                    </Text>

                                    <View style={styles.phoneInputContainer}>
                                        <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>Manual Entry</Text>
                                        <View style={[styles.phoneRow, { backgroundColor: colors.background, borderColor: colors.border }]}>
                                            <TouchableOpacity style={styles.countryPickerButton} onPress={() => setShowCountryPicker(true)}>
                                                <Text style={[styles.countryCodeText, { color: colors.text }]}>{selectedCountry.flag} {selectedCountry.code}</Text>
                                                <ChevronDown size={16} color={colors.textSecondary} style={{ marginLeft: 6 }} />
                                            </TouchableOpacity>
                                            <AppTextInput
                                                style={[styles.phoneInput, { color: colors.text }]}
                                                placeholder="Phone Number"
                                                value={memberIdentifier}
                                                onChangeText={setMemberIdentifier}
                                                keyboardType="phone-pad"
                                                returnKeyType="done"
                                                onSubmitEditing={handleManualAdd}
                                            />
                                        </View>
                                        <TouchableOpacity
                                            style={[styles.btn, { backgroundColor: colors.primary, marginTop: 12, opacity: addingMember ? 0.6 : 1 }]}
                                            onPress={handleManualAdd}
                                            disabled={addingMember}
                                        >
                                            {addingMember ? (
                                                <ActivityIndicator color="white" size="small" />
                                            ) : (
                                                <Text style={{ color: 'white', textAlign: 'center', fontWeight: '600', fontSize: 16 }}>Add Member</Text>
                                            )}
                                        </TouchableOpacity>
                                    </View>

                                    <View style={{ marginVertical: 20, flexDirection: 'row', alignItems: 'center' }}>
                                        <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
                                        <Text style={{ marginHorizontal: 10, color: colors.textSecondary, fontWeight: '600' }}>OR</Text>
                                        <View style={{ flex: 1, height: 1, backgroundColor: colors.border }} />
                                    </View>

                                    <TouchableOpacity
                                        style={[styles.actionBtn, { backgroundColor: colors.border, marginBottom: 12, justifyContent: 'center' }]}
                                        onPress={loadContacts}
                                        disabled={loadingContacts}
                                    >
                                        <Users size={20} color={colors.text} style={{ marginRight: 8 }} />
                                        <Text style={{ color: colors.text, fontWeight: '600', fontSize: 16 }}>
                                            {loadingContacts ? 'Loading...' : 'Select from Phonebook'}
                                        </Text>
                                    </TouchableOpacity>

                                    <TouchableOpacity style={[styles.actionBtn, { backgroundColor: colors.primary, justifyContent: 'center' }]} onPress={handleShareLink}>
                                        <Share2 size={20} color="white" style={{ marginRight: 8 }} />
                                        <Text style={{ color: 'white', fontWeight: '600', fontSize: 16 }}>Share link to join</Text>
                                    </TouchableOpacity>
                                </ScrollView>
                            )}
                        </View>
                    </View>
                </KeyboardAvoidingView>
            </Modal>

            {/* Country Picker Modal */}
            <Modal visible={showCountryPicker} animationType="slide" transparent>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalContent, { backgroundColor: colors.surface, height: '60%' }]}>
                        <View style={styles.modalHeader}>
                            <Text style={[styles.modalTitle, { color: colors.text }]}>Select Country</Text>
                            <TouchableOpacity onPress={() => setShowCountryPicker(false)}>
                                <X size={24} color={colors.textSecondary} />
                            </TouchableOpacity>
                        </View>
                        <FlatList
                            data={COUNTRIES}
                            keyExtractor={(item) => item.code}
                            renderItem={({ item }) => (
                                <TouchableOpacity
                                    style={{ flexDirection: 'row', padding: 16, borderBottomWidth: 1, borderBottomColor: colors.border, alignItems: 'center' }}
                                    onPress={() => {
                                        setSelectedCountry(item);
                                        setShowCountryPicker(false);
                                    }}
                                >
                                    <Text style={{ fontSize: 24, marginRight: 12 }}>{item.flag}</Text>
                                    <Text style={{ fontSize: 16, color: colors.text, flex: 1 }}>{item.country}</Text>
                                    <Text style={{ fontSize: 16, color: colors.textSecondary }}>{item.code}</Text>
                                </TouchableOpacity>
                            )}
                        />
                    </View>
                </View>
            </Modal>

            {/* Contacts Picker Modal */}
            <Modal visible={contactModalVisible} animationType="slide" transparent>
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalContent, { backgroundColor: colors.surface, height: '80%' }]}>
                        <View style={styles.modalHeader}>
                            <Text style={[styles.modalTitle, { color: colors.text }]}>Select Contacts</Text>
                            <TouchableOpacity onPress={() => setContactModalVisible(false)}>
                                <X size={24} color={colors.textSecondary} />
                            </TouchableOpacity>
                        </View>
                        <View style={{ paddingHorizontal: 4, paddingBottom: 10 }}>
                            <AppTextInput
                                bordered
                                style={{ backgroundColor: colors.background, color: colors.text, padding: 12, borderRadius: 12 }}
                                placeholder="Search contacts..."
                                value={contactSearchQuery}
                                onChangeText={setContactSearchQuery}
                            />
                        </View>
                        <FlatList
                            data={contactsList.filter(
                                c =>
                                    !contactSearchQuery ||
                                    (c.name && c.name.toLowerCase().includes(contactSearchQuery.toLowerCase())) ||
                                    c.phoneNumbers?.[0]?.number?.includes(contactSearchQuery)
                            )}
                            keyExtractor={(item, index) => String(index)}
                            renderItem={({ item }) => {
                                const phone = item.phoneNumbers?.[0]?.number || '';
                                if (!phone) return null;
                                const isSelected = selectedContacts.has(phone);
                                return (
                                    <TouchableOpacity
                                        style={{ flexDirection: 'row', padding: 16, borderBottomWidth: 1, borderBottomColor: colors.border, alignItems: 'center' }}
                                        onPress={() => toggleContactSelection(phone)}
                                    >
                                        <View
                                            style={{
                                                width: 24,
                                                height: 24,
                                                borderRadius: 12,
                                                borderWidth: 2,
                                                borderColor: isSelected ? colors.primary : colors.border,
                                                backgroundColor: isSelected ? colors.primary : 'transparent',
                                                marginRight: 12,
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                            }}
                                        >
                                            {isSelected && <CheckCircle size={14} color="white" />}
                                        </View>
                                        <View style={{ flex: 1 }}>
                                            <Text style={{ fontSize: 16, color: colors.text, fontWeight: '500' }}>{item.name}</Text>
                                            <Text style={{ fontSize: 14, color: colors.textSecondary }}>{phone}</Text>
                                        </View>
                                    </TouchableOpacity>
                                );
                            }}
                        />
                        <TouchableOpacity style={[styles.btn, { backgroundColor: colors.primary, marginTop: 12 }]} onPress={submitContacts}>
                            <Text style={{ color: 'white', textAlign: 'center', fontWeight: '600', fontSize: 16 }}>
                                Add {selectedContacts.size} Contacts
                            </Text>
                        </TouchableOpacity>
                    </View>
                </View>
            </Modal>
        </>
    );
}

const styles = StyleSheet.create({
    modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 20 },
    modalContent: { padding: 24, borderRadius: 20 },
    modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
    modalTitle: { fontSize: 18, fontWeight: 'bold' },
    modalSub: { fontSize: 13, marginBottom: 16, lineHeight: 18 },
    btn: { padding: 14, borderRadius: 12 },
    actionBtn: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12 },
    phoneInputContainer: { marginBottom: 10 },
    inputLabel: { fontSize: 13, fontWeight: '600', marginBottom: 8 },
    phoneRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 12, borderWidth: 1, overflow: 'hidden' },
    countryPickerButton: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 14, borderRightWidth: 1, borderRightColor: 'rgba(150,150,150,0.2)' },
    countryCodeText: { fontSize: 16, fontWeight: '500' },
    phoneInput: { flex: 1, fontSize: 16, paddingHorizontal: 14, paddingVertical: 14 },
});
