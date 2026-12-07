import React, { useState, useEffect } from 'react';
import {
    View,
    Text,
    TouchableOpacity,
    StyleSheet,
    Modal,
    ActivityIndicator,
    Platform,
    Keyboard,
    Alert,
} from 'react-native';
import { MapPin, X, Navigation } from 'lucide-react-native';
import MapView, { Marker, Region, PROVIDER_GOOGLE } from 'react-native-maps';
import * as Location from 'expo-location';
import { useTheme } from '../contexts/ThemeContext';
import {
    fetchAddressForCoords,
    fetchNearbyPlaces,
    formatLandmarkLabel,
} from '../utils/placesService';

interface LocationPickerProps {
    label?: string;
    value: string;
    onChange: (location: string, coords?: { latitude: number; longitude: number }) => void;
    placeholder?: string;
}

export default function LocationPicker({
    label,
    value,
    onChange,
    placeholder = 'Choose Current Location or Select on Map',
}: LocationPickerProps) {
    const { theme, colors } = useTheme();
    const [modalVisible, setModalVisible] = useState(false);

    const [loading, setLoading] = useState(false);
    const [locatingInline, setLocatingInline] = useState(false);

    const [userCoords, setUserCoords] = useState<{ lat: number; lon: number } | null>(null);
    const [region, setRegion] = useState<Region>({
        latitude: 11.3992,
        longitude: 79.6935,
        latitudeDelta: 0.02,
        longitudeDelta: 0.02,
    });
    const [markerCoord, setMarkerCoord] = useState<{ latitude: number; longitude: number } | null>(null);
    const [selectedPoiName, setSelectedPoiName] = useState<string | null>(null);

    // Preload device coordinates if permission is already granted
    useEffect(() => {
        (async () => {
            try {
                const { status } = await Location.getForegroundPermissionsAsync();
                if (status === 'granted') {
                    const loc =
                        (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null)) ||
                        (await Location.getLastKnownPositionAsync());
                    if (loc) {
                        const c = { lat: loc.coords.latitude, lon: loc.coords.longitude };
                        setUserCoords(c);
                        setRegion({
                            latitude: c.lat,
                            longitude: c.lon,
                            latitudeDelta: 0.015,
                            longitudeDelta: 0.015,
                        });
                    }
                }
            } catch {}
        })();
    }, []);

    const useCurrentLocation = async () => {
        Keyboard.dismiss();
        setLoading(true);
        setLocatingInline(true);
        try {
            const { status } = await Location.requestForegroundPermissionsAsync();
            if (status !== 'granted') {
                Alert.alert('Permission Denied', 'Please allow Location permission in phone settings to get your exact location.');
                return;
            }
            const location = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.BestForNavigation });
            const coords = { lat: location.coords.latitude, lon: location.coords.longitude };
            setUserCoords(coords);

            let address = await fetchAddressForCoords(location.coords.latitude, location.coords.longitude);
            if (address.startsWith('Location (')) {
                try {
                    const nativeGeo = await Location.reverseGeocodeAsync({
                        latitude: location.coords.latitude,
                        longitude: location.coords.longitude,
                    });
                    if (nativeGeo?.[0]) {
                        const g = nativeGeo[0];
                        const parts = [g.name, g.street, g.district, g.subregion, g.city, g.postalCode].filter(Boolean);
                        const uniq: string[] = [];
                        for (const p of parts) {
                            if (p && !uniq.some(u => u.toLowerCase() === p.toLowerCase())) uniq.push(p);
                        }
                        if (uniq.length > 0) address = uniq.join(', ');
                    }
                } catch {}
            }
            if (address.startsWith('Location (')) {
                try {
                    const nearby = await fetchNearbyPlaces(location.coords.latitude, location.coords.longitude);
                    if (nearby.length > 0 && nearby[0].display_name) {
                        const top = nearby[0];
                        const [topName, ...rest] = top.display_name.split(',');
                        const prefix = formatLandmarkLabel(topName || top.display_name, top.distanceKm);
                        address = rest.length > 0 ? `${prefix}, ${rest.join(',').trim()}` : prefix;
                    }
                } catch {}
            }
            onChange(address, { latitude: location.coords.latitude, longitude: location.coords.longitude });
            setModalVisible(false);
        } catch {
            Alert.alert('GPS Notice', 'Could not get GPS satellite lock. Please ensure phone location is turned on.');
        } finally {
            setLoading(false);
            setLocatingInline(false);
        }
    };

    const handleMapConfirm = async () => {
        if (!markerCoord) return;
        setLoading(true);
        try {
            const resolved = await fetchAddressForCoords(markerCoord.latitude, markerCoord.longitude);
            const cleanedResolved = resolved.startsWith('Location (') ? '' : resolved;
            const address = selectedPoiName
                ? (cleanedResolved && cleanedResolved.toLowerCase().includes(selectedPoiName.toLowerCase())
                    ? cleanedResolved
                    : [selectedPoiName, cleanedResolved].filter(Boolean).join(', '))
                : resolved;
            onChange(address, { latitude: markerCoord.latitude, longitude: markerCoord.longitude });
            setUserCoords({ lat: markerCoord.latitude, lon: markerCoord.longitude });
            setSelectedPoiName(null);
            setModalVisible(false);
        } finally {
            setLoading(false);
        }
    };

    const centerMapOnMe = async () => {
        try {
            setLoading(true);
            const { status } = await Location.requestForegroundPermissionsAsync();
            if (status === 'granted') {
                const location = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
                const coords = { lat: location.coords.latitude, lon: location.coords.longitude };
                setUserCoords(coords);
                setRegion({
                    latitude: location.coords.latitude,
                    longitude: location.coords.longitude,
                    latitudeDelta: 0.01,
                    longitudeDelta: 0.01,
                });
                setMarkerCoord({
                    latitude: location.coords.latitude,
                    longitude: location.coords.longitude,
                });
                setSelectedPoiName(null);
            }
        } catch (e) {
            console.error(e);
        } finally {
            setLoading(false);
        }
    };

    const openMapDirectly = () => {
        Keyboard.dismiss();
        if (userCoords && !markerCoord) {
            setRegion({
                latitude: userCoords.lat,
                longitude: userCoords.lon,
                latitudeDelta: 0.01,
                longitudeDelta: 0.01,
            });
            setMarkerCoord({ latitude: userCoords.lat, longitude: userCoords.lon });
        }
        setModalVisible(true);
        centerMapOnMe();
    };

    return (
        <View style={styles.wrapper}>
            {label ? <Text style={[styles.label, { color: colors.text }]}>{label}</Text> : null}

            <TouchableOpacity
                activeOpacity={0.85}
                onPress={openMapDirectly}
                style={[styles.displayBox, { backgroundColor: colors.surface, borderColor: colors.inputBorder, borderWidth: theme === 'light' ? 1.5 : 1 }]}
            >
                <MapPin size={18} color={value ? colors.primary : colors.textSecondary} style={{ marginRight: 10, marginTop: 2 }} />
                <Text
                    style={[
                        styles.displayText,
                        { color: value ? colors.text : colors.placeholder, flex: 1 },
                    ]}
                    numberOfLines={3}
                >
                    {value || placeholder}
                </Text>
                {!!value && (
                    <TouchableOpacity
                        onPress={(e) => {
                            e.stopPropagation?.();
                            onChange('');
                        }}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                        style={{ marginLeft: 8, padding: 2 }}
                    >
                        <X size={16} color={colors.textSecondary} />
                    </TouchableOpacity>
                )}
            </TouchableOpacity>

            <View style={styles.inlineActionRow}>
                <TouchableOpacity
                    onPress={useCurrentLocation}
                    style={[styles.inlineActionBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    disabled={locatingInline}
                >
                    {locatingInline ? (
                        <ActivityIndicator size="small" color={colors.primary} style={{ marginRight: 6 }} />
                    ) : (
                        <Navigation size={15} color={colors.primary} style={{ marginRight: 6 }} />
                    )}
                    <Text style={[styles.inlineActionText, { color: colors.primary }]}>
                        {locatingInline ? 'Acquiring GPS...' : 'Use my current location'}
                    </Text>
                </TouchableOpacity>

                <TouchableOpacity
                    onPress={openMapDirectly}
                    style={[styles.inlineActionBtn, { backgroundColor: colors.surface, borderColor: colors.border }]}
                >
                    <MapPin size={15} color={colors.primary} style={{ marginRight: 6 }} />
                    <Text style={[styles.inlineActionText, { color: colors.primary }]}>Select on Map</Text>
                </TouchableOpacity>
            </View>

            <Modal visible={modalVisible} animationType="slide" transparent>
                <View style={[styles.overlay, { backgroundColor: 'rgba(0,0,0,0.5)' }]}>
                    <View style={[styles.container, { backgroundColor: colors.surface }]}>
                        <View style={[styles.header, { borderBottomColor: colors.border }]}>
                            <Text style={[styles.title, { color: colors.text }]}>
                                Select Place on Google Map
                            </Text>
                            <TouchableOpacity onPress={() => setModalVisible(false)} style={{ padding: 4 }}>
                                <X size={24} color={colors.textSecondary} />
                            </TouchableOpacity>
                        </View>

                        <View style={styles.mapContainer}>
                            <MapView
                                provider={PROVIDER_GOOGLE}
                                style={styles.map}
                                region={region}
                                onRegionChangeComplete={setRegion}
                                onPress={(e) => {
                                    setSelectedPoiName(null);
                                    setMarkerCoord(e.nativeEvent.coordinate);
                                }}
                                onPoiClick={(e) => {
                                    const poi = e.nativeEvent;
                                    setSelectedPoiName(poi.name ? poi.name.replace(/\n/g, ' ') : null);
                                    setMarkerCoord(poi.coordinate);
                                }}
                                showsUserLocation={true}
                                showsPointsOfInterest={true}
                                showsBuildings={true}
                                showsCompass={true}
                            >
                                {markerCoord && (
                                    <Marker
                                        coordinate={markerCoord}
                                        title={selectedPoiName || 'Selected Pin'}
                                    />
                                )}
                            </MapView>

                            {selectedPoiName && (
                                <View style={[styles.poiBanner, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                                    <MapPin size={16} color={colors.primary} />
                                    <Text style={{ color: colors.text, fontWeight: '600', fontSize: 13, marginLeft: 6, flex: 1 }} numberOfLines={1}>
                                        {selectedPoiName}
                                    </Text>
                                </View>
                            )}

                            <TouchableOpacity style={[styles.myLocationBtn, { backgroundColor: colors.surface }]} onPress={centerMapOnMe}>
                                <Navigation size={20} color={colors.primary} />
                            </TouchableOpacity>

                            <View style={[styles.mapFooter, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
                                <TouchableOpacity style={styles.textBtn} onPress={() => setModalVisible(false)}>
                                    <Text style={{ color: colors.textSecondary, fontWeight: '600' }}>Cancel</Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                    style={[styles.confirmBtn, { backgroundColor: markerCoord ? colors.primary : colors.border }]}
                                    disabled={!markerCoord || loading}
                                    onPress={handleMapConfirm}
                                >
                                    {loading ? (
                                        <ActivityIndicator color="#FFF" />
                                    ) : (
                                        <Text style={{ color: 'white', fontWeight: 'bold' }}>Confirm Pin</Text>
                                    )}
                                </TouchableOpacity>
                            </View>
                        </View>
                    </View>
                </View>
            </Modal>
        </View>
    );
}

const styles = StyleSheet.create({
    wrapper: { width: '100%', marginBottom: 8 },
    label: { fontSize: 14, fontWeight: '600', marginBottom: 6 },
    displayBox: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        minHeight: 52,
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 14,
        paddingVertical: 14,
        marginBottom: 4,
    },
    displayText: {
        fontSize: 15,
        lineHeight: 22,
    },
    inlineActionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, marginBottom: 10, flexWrap: 'wrap' },
    inlineActionBtn: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 7 },
    inlineActionText: { fontSize: 13, fontWeight: '600' },
    overlay: { flex: 1, justifyContent: 'flex-end' },
    container: {
        height: '85%',
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        overflow: 'hidden',
        elevation: 10,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: -2 },
        shadowOpacity: 0.1,
        shadowRadius: 8,
    },
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 20, borderBottomWidth: 1 },
    title: { fontSize: 17, fontWeight: 'bold' },
    mapContainer: { flex: 1, position: 'relative' },
    map: { flex: 1 },
    poiBanner: {
        position: 'absolute',
        top: 12,
        left: 16,
        right: 16,
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 12,
        borderWidth: 1,
        elevation: 5,
    },
    myLocationBtn: {
        position: 'absolute',
        bottom: 90,
        right: 16,
        width: 48,
        height: 48,
        borderRadius: 24,
        alignItems: 'center',
        justifyContent: 'center',
        elevation: 4,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 4,
    },
    mapFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 16, paddingBottom: Platform.OS === 'ios' ? 32 : 16, borderTopWidth: 1 },
    textBtn: { padding: 8 },
    confirmBtn: { paddingHorizontal: 20, paddingVertical: 12, borderRadius: 8, minWidth: 120, alignItems: 'center' },
});
