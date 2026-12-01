import React from 'react';
import { Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { MessageCircle, Phone, X } from 'lucide-react-native';
import { useTheme } from '../contexts/ThemeContext';

export interface LeadRecord {
    notificationId?: string;
    itemId: string;
    complaintId?: string | null;
    verified?: boolean;
    callFeedback?: string | null;
    callFeedbackAt?: string | null;
    item?: {
        id: string;
        name: string;
        category?: string;
        location?: string;
        date?: string;
        description?: string;
        contactInfo?: string | null;
        status?: string;
        userId?: string | null;
        founderName?: string;
    };
}

interface LeadDetailsModalProps {
    visible: boolean;
    title?: string;
    leads: LeadRecord[];
    contactLoadingKey?: string | null;
    onClose: () => void;
    onContact: (lead: LeadRecord, mode: 'call' | 'chat') => void;
    onClaim: (lead: LeadRecord) => void;
}

export default function LeadDetailsModal({
    visible,
    title = 'Lead Details',
    leads,
    contactLoadingKey,
    onClose,
    onContact,
    onClaim,
}: LeadDetailsModalProps) {
    const { colors } = useTheme();

    return (
        <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
            <View style={styles.overlay}>
                <View style={[styles.sheet, { backgroundColor: colors.surface }]}>
                    <View style={styles.header}>
                        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
                            {title}
                        </Text>
                        <TouchableOpacity onPress={onClose} style={{ padding: 4 }}>
                            <X size={22} color={colors.textSecondary} />
                        </TouchableOpacity>
                    </View>

                    <ScrollView contentContainerStyle={styles.list}>
                        {leads.map((lead) => (
                            <View
                                key={`${lead.itemId}-${lead.notificationId || ''}`}
                                style={[styles.card, { backgroundColor: colors.background, borderColor: colors.border }]}
                            >
                                <View style={styles.cardHeader}>
                                    <Text style={[styles.itemName, { color: colors.text }]} numberOfLines={2}>
                                        {lead.item?.name || 'Matched Item'}
                                    </Text>
                                    <View style={[styles.statusBadge, { backgroundColor: lead.verified ? '#10B98120' : '#F59E0B20' }]}>
                                        <Text style={{ fontSize: 11, fontWeight: '700', color: lead.verified ? '#10B981' : '#D97706' }}>
                                            {lead.verified ? 'VERIFIED' : 'PENDING CLAIM'}
                                        </Text>
                                    </View>
                                </View>

                                {lead.item?.founderName ? (
                                    <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                                        👤 Reported by: {lead.item.founderName}
                                    </Text>
                                ) : null}
                                {lead.item?.location ? (
                                    <Text style={[styles.metaText, { color: colors.textSecondary }]}>📍 {lead.item.location}</Text>
                                ) : null}
                                {lead.item?.date ? (
                                    <Text style={[styles.metaText, { color: colors.textSecondary }]}>📅 {lead.item.date}</Text>
                                ) : null}
                                {lead.item?.description ? (
                                    <Text style={[styles.descText, { color: colors.text }]}>{lead.item.description}</Text>
                                ) : null}
                                {lead.callFeedback ? (
                                    <Text style={styles.feedbackText}>Call Status: {lead.callFeedback}</Text>
                                ) : null}

                                {lead.verified ? (
                                    <View style={styles.actionsRow}>
                                        <TouchableOpacity
                                            style={[styles.actionBtn, { backgroundColor: '#10B981' }]}
                                            onPress={() => onContact(lead, 'call')}
                                            disabled={contactLoadingKey === `${lead.itemId}:call`}
                                        >
                                            <Phone size={15} color="#FFF" />
                                            <Text style={styles.actionText}>
                                                {contactLoadingKey === `${lead.itemId}:call` ? 'Calling...' : 'Call Founder'}
                                            </Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                            style={[styles.actionBtn, { backgroundColor: colors.primary }]}
                                            onPress={() => onContact(lead, 'chat')}
                                            disabled={contactLoadingKey === `${lead.itemId}:chat`}
                                        >
                                            <MessageCircle size={15} color="#FFF" />
                                            <Text style={styles.actionText}>
                                                {contactLoadingKey === `${lead.itemId}:chat` ? 'Opening...' : 'Message'}
                                            </Text>
                                        </TouchableOpacity>
                                    </View>
                                ) : (
                                    <TouchableOpacity
                                        style={[styles.claimBtn, { backgroundColor: colors.primary }]}
                                        onPress={() => onClaim(lead)}
                                    >
                                        <Text style={styles.actionText}>Verify & Claim Item</Text>
                                    </TouchableOpacity>
                                )}
                            </View>
                        ))}
                    </ScrollView>
                </View>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.5)',
        justifyContent: 'flex-end',
    },
    sheet: {
        borderTopLeftRadius: 22,
        borderTopRightRadius: 22,
        padding: 20,
        maxHeight: '80%',
    },
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 14,
    },
    title: {
        fontSize: 18,
        fontWeight: 'bold',
        flex: 1,
        marginRight: 8,
    },
    list: {
        gap: 12,
        paddingBottom: 16,
    },
    card: {
        borderWidth: 1,
        borderRadius: 14,
        padding: 14,
        gap: 6,
    },
    cardHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 8,
    },
    itemName: {
        fontSize: 16,
        fontWeight: '700',
        flex: 1,
    },
    statusBadge: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 8,
    },
    metaText: {
        fontSize: 13,
    },
    descText: {
        fontSize: 13,
        marginTop: 2,
    },
    feedbackText: {
        fontSize: 12,
        fontWeight: '600',
        color: '#059669',
        marginTop: 2,
    },
    actionsRow: {
        flexDirection: 'row',
        gap: 10,
        marginTop: 8,
    },
    actionBtn: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        paddingVertical: 10,
        borderRadius: 10,
    },
    claimBtn: {
        marginTop: 8,
        paddingVertical: 10,
        borderRadius: 10,
        alignItems: 'center',
    },
    actionText: {
        color: '#FFF',
        fontWeight: '700',
        fontSize: 13,
    },
});
