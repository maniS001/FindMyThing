import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Calendar, ChevronRight, MapPin } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Button from '../../components/Button';
import Card from '../../components/Card';
import ComplaintAdModal from '../../components/ComplaintAdModal';
import { API_URL } from '../../constants/api';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { addComplaint, Item, aiSearchItems } from '../../store';
import { consumePrefetchedSearchResults } from '../../utils/searchCache';

export default function SearchResults() {
    const params = useLocalSearchParams<{
        name: string;
        category: string;
        location: string;
        date: string;
        description: string;
        contactInfo: string;
        exposePhoneNumber: string;
        latitude: string;
        longitude: string;
        imageUris: string;
        cashPrize: string;
        notifyRadius: string;
        targetCommunityId: string;
        targetOrganizationId: string;
        searchCacheKey: string;
    }>();
    const router = useRouter();
    const { colors } = useTheme();
    const { user, token } = useAuth();
    const { width } = useWindowDimensions();
    const numColumns = width >= 600 ? 2 : 1;
    const [results, setResults] = useState<Item[]>([]);
    const [loading, setLoading] = useState(false);
    const [filing, setFiling] = useState(false);
    const [adModalVisible, setAdModalVisible] = useState(false);
    const [restoredDraft, setRestoredDraft] = useState<any>(null);
    const pendingAutoRef = useRef(false);
    const hasFetchedRef = useRef(false);

    useEffect(() => {
        if (!token || !user) return;
        AsyncStorage.getItem('pendingResultsDraft').then((raw) => {
            if (!raw) return;
            try {
                const parsed = JSON.parse(raw);
                setRestoredDraft(parsed);
                AsyncStorage.removeItem('pendingResultsDraft').catch(() => {});
            } catch {}
        }).catch(() => {});
    }, [token, user]);

    const effectiveParams = {
        name: params.name || restoredDraft?.name || '',
        category: params.category || restoredDraft?.category || '',
        location: params.location || restoredDraft?.location || '',
        date: params.date || restoredDraft?.date || '',
        description: params.description || restoredDraft?.description || '',
        contactInfo: params.contactInfo || restoredDraft?.contactInfo || '',
        exposePhoneNumber: params.exposePhoneNumber || restoredDraft?.exposePhoneNumber || 'false',
        latitude: params.latitude || restoredDraft?.latitude || '',
        longitude: params.longitude || restoredDraft?.longitude || '',
        imageUris: params.imageUris || restoredDraft?.imageUris || '',
        cashPrize: params.cashPrize || restoredDraft?.cashPrize || '',
        notifyRadius: params.notifyRadius || restoredDraft?.notifyRadius || '',
        targetCommunityId: params.targetCommunityId || restoredDraft?.targetCommunityId || '',
        targetOrganizationId: params.targetOrganizationId || restoredDraft?.targetOrganizationId || '',
    };

    const submitComplaintDirect = useCallback(async (isAuto = false) => {
        if (!effectiveParams.name || !effectiveParams.location) {
            Alert.alert('Missing Information', 'Please go back and fill in required fields (item name, location).');
            return;
        }

        setFiling(true);
        try {
            // Parse image URIs from params
            const imageUris = effectiveParams.imageUris ? JSON.parse(effectiveParams.imageUris) : [];

            // Convert images to base64
            const { convertImagesToBase64 } = await import('../../utils/imageUtils');
            const base64Images = imageUris.length > 0
                ? await convertImagesToBase64(imageUris)
                : [];

            await addComplaint({
                name: effectiveParams.name,
                category: effectiveParams.category || '',
                location: effectiveParams.location,
                date: effectiveParams.date || new Date().toISOString().split('T')[0],
                description: effectiveParams.description || '',
                contactInfo: effectiveParams.contactInfo?.trim() || undefined,
                exposePhoneNumber: effectiveParams.exposePhoneNumber === 'true' && Boolean(effectiveParams.contactInfo?.trim()),
                latitude: effectiveParams.latitude ? parseFloat(effectiveParams.latitude) : undefined,
                longitude: effectiveParams.longitude ? parseFloat(effectiveParams.longitude) : undefined,
                imageUris: base64Images,
                userId: user?.id,
                cashPrize: effectiveParams.cashPrize?.trim() || undefined,
                notifyRadius: effectiveParams.notifyRadius ? parseInt(effectiveParams.notifyRadius) : undefined,
                targetCommunityId: effectiveParams.targetCommunityId || undefined,
                targetOrganizationId: effectiveParams.targetOrganizationId || undefined,
            });
            await AsyncStorage.removeItem('pendingSearchComplaintDraft').catch(() => {});
            setAdModalVisible(false);
            router.replace({
                pathname: '/success',
                params: {
                    type: 'complaint',
                    ...(isAuto ? {
                        message: 'No matching found items were found right now, so your lost-item complaint was automatically filed! We will notify you as soon as someone reports a match.'
                    } : {}),
                }
            });
        } catch (error) {
            setAdModalVisible(false);
            Alert.alert('Error', 'Failed to file complaint. Please try again.');
        } finally {
            setFiling(false);
        }
    }, [effectiveParams, router, user?.id]);

    const handleFileComplaint = useCallback(async (isAuto = false) => {
        if (!effectiveParams.name || !effectiveParams.location) {
            Alert.alert('Missing Information', 'Please go back and fill in required fields (item name, location).');
            return;
        }
        if (!token || !user) {
            await AsyncStorage.setItem('pendingResultsDraft', JSON.stringify({
                ...effectiveParams,
                isAuto,
            })).catch(() => {});
            router.push({
                pathname: '/auth/login',
                params: {
                    redirect: '/victim/results',
                    hint: 'Sign in to verify with AI and file your lost-item complaint.',
                },
            } as never);
            return;
        }

        // Run AI complaint validation only when authenticated
        setFiling(true);
        try {
            const aiRes = await fetch(`${API_URL}/ai/validate-complaint`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    name: effectiveParams.name.trim(),
                    category: effectiveParams.category || '',
                    description: effectiveParams.description?.trim() || '',
                    location: effectiveParams.location.trim(),
                    date: (effectiveParams.date || new Date().toISOString()).split('T')[0],
                }),
            });
            const aiData = await aiRes.json();
            if (!aiData.valid) {
                const filteredIssues = (aiData.issues || []).filter(
                    (i: string) => !/(date|future|past|time|when)/i.test(i)
                );
                if (filteredIssues.length > 0) {
                    setFiling(false);
                    Alert.alert('Please Review Complaint Details', filteredIssues.join('\n'));
                    return;
                }
            }
        } catch {
            // AI unavailable — allow submission
        } finally {
            setFiling(false);
        }

        pendingAutoRef.current = isAuto;
        setAdModalVisible(true);
    }, [effectiveParams, router, token, user]);

    useEffect(() => {
        if (hasFetchedRef.current) return;
        hasFetchedRef.current = true;
        if (params.searchCacheKey) {
            const pre = consumePrefetchedSearchResults(params.searchCacheKey);
            if (pre) {
                setResults(pre);
                return;
            }
        }
        const fetchResults = async () => {
            if (effectiveParams.name) {
                setLoading(true);
                try {
                    const items = await aiSearchItems({
                        name: effectiveParams.name.trim(),
                        category: effectiveParams.category,
                        location: effectiveParams.location?.trim(),
                        description: effectiveParams.description?.trim(),
                    });
                    setResults(items);
                    if (items.length === 0 && effectiveParams.location && token && user) {
                        pendingAutoRef.current = true;
                        setAdModalVisible(true);
                    }
                } finally {
                    setLoading(false);
                }
            }
        };
        fetchResults();
    }, [effectiveParams.name, effectiveParams.category, effectiveParams.location, effectiveParams.description, params.searchCacheKey, token, user]);

    const renderItem = ({ item }: { item: Item }) => {
        let imageUris: string[] = [];
        try {
            if (Array.isArray(item.imageUris)) {
                imageUris = item.imageUris;
            } else if (typeof item.imageUris === 'string') {
                // Try to parse if it looks like JSON array
                const uriString = item.imageUris as string;
                if (uriString.startsWith('[')) {
                    const parsed = JSON.parse(uriString);
                    if (Array.isArray(parsed)) imageUris = parsed;
                } else {
                    imageUris = [uriString];
                }
            }

            // Fallback to imageUri if imageUris is empty
            if (imageUris.length === 0 && item.imageUri) {
                imageUris = [item.imageUri];
            }
        } catch (e) {
            console.log('Error parsing images:', e);
            if (item.imageUri) imageUris = [item.imageUri];
        }

        const handleSelectItemToClaim = async () => {
            try {
                let parsedImgs: string[] = [];
                try {
                    parsedImgs = params.imageUris ? JSON.parse(params.imageUris) : [];
                } catch {}
                await AsyncStorage.setItem('pendingSearchComplaintDraft', JSON.stringify({
                    name: params.name || '',
                    category: params.category || '',
                    location: params.location || '',
                    date: params.date || new Date().toISOString().split('T')[0],
                    description: params.description || '',
                    contactInfo: params.contactInfo?.trim() || undefined,
                    exposePhoneNumber: params.exposePhoneNumber === 'true' && Boolean(params.contactInfo?.trim()),
                    latitude: params.latitude ? parseFloat(params.latitude) : undefined,
                    longitude: params.longitude ? parseFloat(params.longitude) : undefined,
                    imageUris: parsedImgs,
                    cashPrize: params.cashPrize?.trim() || undefined,
                    notifyRadius: params.notifyRadius ? parseInt(params.notifyRadius) : undefined,
                    targetCommunityId: params.targetCommunityId || undefined,
                    targetOrganizationId: params.targetOrganizationId || undefined,
                }));
            } catch {}
            if (!token || !user) {
                router.push({
                    pathname: '/auth/login',
                    params: {
                        redirect: `/victim/claim/${item.id}?fromSearch=1`,
                        hint: 'Sign in to claim this item.',
                    },
                } as never);
                return;
            }
            router.push(`/victim/claim/${item.id}?fromSearch=1`);
        };

        return (
            <TouchableOpacity
                onPress={handleSelectItemToClaim}
                activeOpacity={0.9}
                style={styles.cardWrapper}
            >
                <Card style={styles.itemCard}>
                    {imageUris.length > 0 ? (
                        <View style={[styles.itemImage, styles.noImagePlaceholder, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            <View style={{ alignItems: 'center', justifyContent: 'center' }}>
                                <Text style={{ fontSize: 24, marginBottom: 4 }}>🔒</Text>
                                <Text style={[styles.noImageText, { color: colors.textSecondary, textAlign: 'center' }]}>
                                    Image hidden for security
                                </Text>
                            </View>
                        </View>
                    ) : (
                        <View style={[styles.itemImage, styles.noImagePlaceholder, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                            <Text style={[styles.noImageText, { color: colors.textSecondary }]}>No Image</Text>
                        </View>
                    )}

                    <View style={styles.itemHeader}>
                        <Text style={[styles.itemName, { color: colors.text }]}>{item.name}</Text>
                        <View style={styles.badge}>
                            <Text style={styles.badgeText}>Found</Text>
                        </View>
                    </View>

                    <View style={styles.row}>
                        <MapPin size={16} color={colors.textSecondary} />
                        <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>{item.location}</Text>
                    </View>

                    <View style={styles.row}>
                        <Calendar size={16} color={colors.textSecondary} />
                        <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>{item.date}</Text>
                    </View>

                    <Text style={[styles.description, { color: colors.textSecondary }]} numberOfLines={2}>
                        {item.description}
                    </Text>

                    <View style={[styles.footer, { borderTopColor: colors.border }]}>
                        <Text style={[styles.claimText, { color: colors.primary }]}>Tap to Claim</Text>
                        <ChevronRight size={20} color={colors.primary} />
                    </View>
                </Card>
            </TouchableOpacity>
        );
    };

    return (
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['bottom']}>
            <View style={[styles.header, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
                <Text style={[styles.title, { color: colors.text }]}>Results for "{params.name}"</Text>
                <Text style={[styles.subtitle, { color: colors.textSecondary }]}>{results.length} items found</Text>
            </View>

            {loading ? (
                <View style={styles.loadingContainer}>
                    <ActivityIndicator size="large" color={colors.primary} />
                    <Text style={[styles.loadingText, { color: colors.textSecondary }]}>Searching for items...</Text>
                </View>
            ) : (
                <FlatList
                    data={results}
                    renderItem={renderItem}
                    keyExtractor={item => item.id}
                    key={numColumns}
                    numColumns={numColumns}
                    contentContainerStyle={styles.list}
                    columnWrapperStyle={numColumns > 1 ? styles.columnWrapper : undefined}
                    ListEmptyComponent={
                        <View style={styles.emptyState}>
                            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>No items found matching your search.</Text>
                        </View>
                    }
                />
            )}

            <View style={[styles.complainButtonContainer, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
                <Text style={[styles.complainHint, { color: colors.text }]}>
                    {results.length > 0
                        ? "Didn't find your item in the list above?"
                        : "No matches found?"}
                </Text>
                <Button
                    title="File a Complaint"
                    onPress={() => handleFileComplaint(false)}
                    loading={filing}
                    variant="secondary"
                />
                <Text style={[styles.complainSubtext, { color: colors.textSecondary }]}>
                    We'll notify you if someone reports finding a matching item
                </Text>
            </View>

            <ComplaintAdModal
                visible={adModalVisible}
                submitting={filing}
                onAdCompleted={() => submitComplaintDirect(pendingAutoRef.current)}
                onCancel={() => { if (!filing) setAdModalVisible(false); }}
            />
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    header: {
        padding: 16,
        paddingBottom: 12,
        borderBottomWidth: 1,
    },
    title: {
        fontSize: 20,
        fontWeight: '700',
    },
    subtitle: {
        fontSize: 14,
        marginTop: 4,
    },
    list: {
        padding: 24,
        gap: 16,
    },
    cardWrapper: {
        flex: 1,
    },
    columnWrapper: {
        gap: 16,
    },
    itemImage: {
        width: '100%',
        aspectRatio: 4 / 3,
        borderRadius: 8,
        marginBottom: 12,
        backgroundColor: '#F1F5F9',
    },
    itemCard: {
        gap: 8,
        flex: 1,
    },
    itemHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 4,
    },
    itemName: {
        fontSize: 18,
        fontWeight: '600',
    },
    badge: {
        backgroundColor: '#DCFCE7',
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 12,
    },
    badgeText: {
        fontSize: 12,
        fontWeight: '600',
        color: '#166534',
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    itemMeta: {
        fontSize: 14,
    },
    description: {
        fontSize: 14,
        marginTop: 4,
        lineHeight: 20,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        marginTop: 8,
        paddingTop: 12,
        borderTopWidth: 1,
    },
    claimText: {
        fontSize: 14,
        fontWeight: '600',
        marginRight: 4,
    },
    emptyState: {
        padding: 40,
        alignItems: 'center',
    },
    emptyText: {
        fontSize: 16,
        textAlign: 'center',
    },
    complainButtonContainer: {
        padding: 24,
        borderTopWidth: 1,
    },
    complainHint: {
        fontSize: 16,
        fontWeight: '600',
        textAlign: 'center',
        marginBottom: 12,
    },
    complainSubtext: {
        fontSize: 13,
        textAlign: 'center',
        marginTop: 8,
    },
    loadingContainer: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        padding: 40,
    },
    loadingText: {
        marginTop: 16,
        fontSize: 16,
    },
    noImagePlaceholder: {
        justifyContent: 'center',
        alignItems: 'center',
        borderWidth: 2,
        borderStyle: 'dashed',
    },
    noImageText: {
        fontSize: 14,
        fontWeight: '600',
    },
});
