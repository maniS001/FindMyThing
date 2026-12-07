import React, { useEffect, useState } from 'react';
import {
    ActivityIndicator,
    FlatList,
    Modal,
    Platform,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { MapPin, Navigation, Search, X } from 'lucide-react-native';
import * as Location from 'expo-location';
import { useTheme } from '../contexts/ThemeContext';
import AppTextInput from './AppTextInput';
import {
    LocationResult,
    fetchAddressForCoords,
    fetchNearbyPlaces,
    resolveGooglePlaceDetails,
    searchPlacesWithFallback,
} from '../utils/placesService';
import { showAlert } from '../utils/alert';

interface ChatLocationModalProps {
    visible: boolean;
    onClose: () => void;
    onSelectLocation: (loc: { latitude: number; longitude: number; label: string }) => void;
}

function getBrowserCoords(timeoutMs = 10000): Promise<{ lat: number; lon: number }> {
    return new Promise((resolve, reject) => {
        if (typeof navigator === 'undefined' || !navigator.geolocation) {
            return reject(new Error('Geolocation not supported'));
        }
        navigator.geolocation.getCurrentPosition(
            (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
            (err) => reject(err),
            { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 5000 }
        );
    });
}

export default function ChatLocationModal({
    visible,
    onClose,
    onSelectLocation,
}: ChatLocationModalProps) {
    const { theme, colors } = useTheme();
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<LocationResult[]>([]);
    const [nearby, setNearby] = useState<LocationResult[]>([]);
    const [userCoords, setUserCoords] = useState<{ lat: number; lon: number } | null>(null);
    const [searching, setSearching] = useState(false);
    const [locatingCurrent, setLocatingCurrent] = useState(false);

    useEffect(() => {
        if (!visible) return;
        setQuery('');
        setResults([]);
        (async () => {
            try {
                let coords: { lat: number; lon: number } | null = null;
                if (Platform.OS === 'web') {
                    coords = await getBrowserCoords(6000).catch(() => null);
                } else {
                    const { status } = await Location.getForegroundPermissionsAsync();
                    if (status === 'granted') {
                        const loc =
                            (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null)) ||
                            (await Location.getLastKnownPositionAsync());
                        if (loc) coords = { lat: loc.coords.latitude, lon: loc.coords.longitude };
                    }
                }
                if (coords) {
                    setUserCoords(coords);
                    const list = await fetchNearbyPlaces(coords.lat, coords.lon);
                    setNearby(list);
                }
            } catch {}
        })();
    }, [visible]);

    useEffect(() => {
        if (!visible) return;
        const trimmed = query.trim();
        if (trimmed.length < 2) {
            setResults([]);
            return;
        }
        const timer = setTimeout(async () => {
            setSearching(true);
            try {
                const found = await searchPlacesWithFallback(trimmed, userCoords);
                setResults(found);
            } finally {
                setSearching(false);
            }
        }, 350);
        return () => clearTimeout(timer);
    }, [query, userCoords, visible]);

    const handleSendCurrentLocation = async () => {
        setLocatingCurrent(true);
        try {
            let lat: number;
            let lon: number;
            if (Platform.OS === 'web') {
                const c = await getBrowserCoords(12000);
                lat = c.lat;
                lon = c.lon;
            } else {
                const { status } = await Location.requestForegroundPermissionsAsync();
                if (status !== 'granted') {
                    showAlert('Permission needed', 'Location permission is required to share your current location.');
                    return;
                }
                const loc =
                    (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch(() => null)) ||
                    (await Location.getLastKnownPositionAsync());
                if (!loc) {
                    showAlert('Location unavailable', 'Unable to determine your GPS location right now.');
                    return;
                }
                lat = loc.coords.latitude;
                lon = loc.coords.longitude;
            }
            const label = await fetchAddressForCoords(lat, lon);
            onSelectLocation({ latitude: lat, longitude: lon, label });
            onClose();
        } catch (err: any) {
            showAlert('Location error', err?.message || 'Could not get your current location.');
        } finally {
            setLocatingCurrent(false);
        }
    };

    const handlePickPlace = async (item: LocationResult) => {
        if (item.googlePlaceId) {
            const details = await resolveGooglePlaceDetails(item.googlePlaceId);
            if (details) {
                onSelectLocation({
                    latitude: details.lat,
                    longitude: details.lon,
                    label: details.display_name || item.display_name,
                });
                onClose();
                return;
            }
        }
        const lat = parseFloat(item.lat);
        const lon = parseFloat(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            showAlert('Location error', 'Could not resolve coordinates for this place.');
            return;
        }
        onSelectLocation({ latitude: lat, longitude: lon, label: item.display_name });
        onClose();
    };

    const displayedList = query.trim().length >= 2 ? results : nearby;

    return (
        <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
            <View style={styles.overlay}>
                <View style={[styles.sheet, { backgroundColor: colors.surface }]}>
                    <View style={[styles.sheetHeader, { borderBottomColor: colors.border }]}>
                        <Text style={[styles.sheetTitle, { color: colors.text }]}>Share Location</Text>
                        <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
                            <X size={22} color={colors.text} />
                        </TouchableOpacity>
                    </View>

                    <TouchableOpacity
                        style={[styles.currentBtn, { backgroundColor: colors.primary + '15', borderColor: colors.primary }]}
                        onPress={handleSendCurrentLocation}
                        disabled={locatingCurrent}
                    >
                        {locatingCurrent ? (
                            <ActivityIndicator size="small" color={colors.primary} />
                        ) : (
                            <Navigation size={20} color={colors.primary} />
                        )}
                        <View style={{ flex: 1 }}>
                            <Text style={[styles.currentBtnTitle, { color: colors.primary }]}>
                                {locatingCurrent ? 'Detecting current location...' : 'Send Current Location'}
                            </Text>
                            <Text style={[styles.currentBtnSub, { color: colors.textSecondary }]}>
                                Uses GPS and resolves nearby landmark
                            </Text>
                        </View>
                    </TouchableOpacity>

                    <View style={[styles.searchBox, { backgroundColor: colors.background, borderColor: colors.inputBorder, borderWidth: theme === 'light' ? 1.5 : 1 }]}>
                        <Search size={18} color={colors.textSecondary} />
                        <AppTextInput
                            style={[styles.searchInput, { color: colors.text }]}
                            value={query}
                            onChangeText={setQuery}
                            placeholder="Search a place or meeting point..."
                        />
                        {searching && <ActivityIndicator size="small" color={colors.primary} />}
                    </View>

                    <FlatList
                        data={displayedList}
                        keyExtractor={(item, idx) => `${item.place_id}_${idx}`}
                        style={styles.list}
                        keyboardShouldPersistTaps="handled"
                        ListHeaderComponent={
                            displayedList.length > 0 ? (
                                <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
                                    {query.trim().length >= 2 ? 'Search Results' : 'Nearby Landmarks'}
                                </Text>
                            ) : null
                        }
                        ListEmptyComponent={
                            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                                {searching
                                    ? 'Searching places...'
                                    : query.trim().length >= 2
                                    ? 'No matching places found.'
                                    : 'Type a landmark or tap Send Current Location above.'}
                            </Text>
                        }
                        renderItem={({ item }) => (
                            <TouchableOpacity
                                style={[styles.placeRow, { borderBottomColor: colors.border }]}
                                onPress={() => handlePickPlace(item)}
                            >
                                <MapPin size={18} color={colors.primary} />
                                <View style={{ flex: 1 }}>
                                    <Text style={[styles.placeTitle, { color: colors.text }]} numberOfLines={2}>
                                        {item.main_text || item.display_name}
                                    </Text>
                                    {!!item.secondary_text && (
                                        <Text style={[styles.placeSub, { color: colors.textSecondary }]} numberOfLines={1}>
                                            {item.secondary_text}
                                        </Text>
                                    )}
                                </View>
                            </TouchableOpacity>
                        )}
                    />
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
        borderTopLeftRadius: 20,
        borderTopRightRadius: 20,
        maxHeight: '82%',
        minHeight: 420,
        paddingBottom: 20,
    },
    sheetHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 18,
        paddingVertical: 14,
        borderBottomWidth: 1,
    },
    sheetTitle: { fontSize: 17, fontWeight: '700' },
    closeBtn: { padding: 4 },
    currentBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        margin: 16,
        marginBottom: 12,
        padding: 14,
        borderRadius: 12,
        borderWidth: 1,
    },
    currentBtnTitle: { fontSize: 15, fontWeight: '700' },
    currentBtnSub: { fontSize: 12, marginTop: 2 },
    searchBox: {
        flexDirection: 'row',
        alignItems: 'center',
        marginHorizontal: 16,
        marginBottom: 8,
        paddingHorizontal: 12,
        borderRadius: 12,
        borderWidth: 1,
        height: 44,
        gap: 8,
    },
    searchInput: { flex: 1, fontSize: 15 },
    list: { paddingHorizontal: 16 },
    sectionHeader: { fontSize: 12, fontWeight: '700', marginTop: 8, marginBottom: 4, textTransform: 'uppercase' },
    emptyText: { textAlign: 'center', paddingVertical: 28, fontSize: 14 },
    placeRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    placeTitle: { fontSize: 14, fontWeight: '600' },
    placeSub: { fontSize: 12, marginTop: 2 },
});
