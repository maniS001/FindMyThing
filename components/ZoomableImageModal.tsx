import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    Animated,
    Image,
    Modal,
    PanResponder,
    Platform,
    StyleSheet,
    Text,
    TouchableOpacity,
    View,
} from 'react-native';
import { Minus, Plus, RotateCcw, X } from 'lucide-react-native';

interface ZoomableImageModalProps {
    visible: boolean;
    uri: string | null;
    onClose: () => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 4;

function clamp(val: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, val));
}

function getTouchDistance(touches: readonly any[]): number {
    if (touches.length < 2) return 0;
    const dx = touches[0].pageX - touches[1].pageX;
    const dy = touches[0].pageY - touches[1].pageY;
    return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Full-screen zoomable & pannable image lightbox supporting pinch-to-zoom,
 * double-tap zoom, drag-to-pan, and +/-/Reset controls on Android, iOS, and Web.
 */
export default function ZoomableImageModal({ visible, uri, onClose }: ZoomableImageModalProps) {
    const [scaleLabel, setScaleLabel] = useState('1.0x');

    const scaleAnim = useRef(new Animated.Value(1)).current;
    const translateXAnim = useRef(new Animated.Value(0)).current;
    const translateYAnim = useRef(new Animated.Value(0)).current;

    const currentScaleRef = useRef(1);
    const currentTranslateRef = useRef({ x: 0, y: 0 });
    const pinchStartDistRef = useRef(0);
    const pinchStartScaleRef = useRef(1);
    const panStartOffsetRef = useRef({ x: 0, y: 0 });
    const isPinchingRef = useRef(false);
    const lastTapRef = useRef(0);

    const applyTransform = (nextScale: number, nextX: number, nextY: number, animated = false) => {
        const clampedScale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
        const maxPan = clampedScale > 1 ? (clampedScale - 1) * 180 : 0;
        const clampedX = clamp(nextX, -maxPan, maxPan);
        const clampedY = clamp(nextY, -maxPan, maxPan);

        currentScaleRef.current = clampedScale;
        currentTranslateRef.current = { x: clampedX, y: clampedY };
        setScaleLabel(`${clampedScale.toFixed(1)}x`);

        if (animated) {
            Animated.parallel([
                Animated.spring(scaleAnim, { toValue: clampedScale, useNativeDriver: true, friction: 7 }),
                Animated.spring(translateXAnim, { toValue: clampedX, useNativeDriver: true, friction: 7 }),
                Animated.spring(translateYAnim, { toValue: clampedY, useNativeDriver: true, friction: 7 }),
            ]).start();
        } else {
            scaleAnim.setValue(clampedScale);
            translateXAnim.setValue(clampedX);
            translateYAnim.setValue(clampedY);
        }
    };

    const resetZoom = (animated = true) => {
        applyTransform(1, 0, 0, animated);
    };

    const stepZoom = (delta: number) => {
        const nextScale = clamp(currentScaleRef.current + delta, MIN_SCALE, MAX_SCALE);
        if (nextScale <= 1.01) {
            resetZoom(true);
        } else {
            applyTransform(nextScale, currentTranslateRef.current.x, currentTranslateRef.current.y, true);
        }
    };

    useEffect(() => {
        if (!visible) {
            resetZoom(false);
        }
    }, [visible, uri]);

    const panResponder = useMemo(
        () =>
            PanResponder.create({
                onStartShouldSetPanResponder: () => true,
                onMoveShouldSetPanResponder: (_, gs) =>
                    Math.abs(gs.dx) > 2 || Math.abs(gs.dy) > 2 || gs.numberActiveTouches >= 2,
                onPanResponderGrant: (evt) => {
                    const touches = evt.nativeEvent.touches;
                    if (touches.length >= 2) {
                        isPinchingRef.current = true;
                        pinchStartDistRef.current = getTouchDistance(touches);
                        pinchStartScaleRef.current = currentScaleRef.current;
                    } else {
                        isPinchingRef.current = false;
                        panStartOffsetRef.current = { ...currentTranslateRef.current };
                        const now = Date.now();
                        if (now - lastTapRef.current < 280) {
                            lastTapRef.current = 0;
                            if (currentScaleRef.current > 1.2) {
                                resetZoom(true);
                            } else {
                                applyTransform(2.5, 0, 0, true);
                            }
                        } else {
                            lastTapRef.current = now;
                        }
                    }
                },
                onPanResponderMove: (evt, gs) => {
                    const touches = evt.nativeEvent.touches;
                    if (touches.length >= 2) {
                        const dist = getTouchDistance(touches);
                        if (!isPinchingRef.current || pinchStartDistRef.current <= 0) {
                            isPinchingRef.current = true;
                            pinchStartDistRef.current = dist;
                            pinchStartScaleRef.current = currentScaleRef.current;
                            return;
                        }
                        const ratio = dist / pinchStartDistRef.current;
                        const nextScale = pinchStartScaleRef.current * ratio;
                        applyTransform(
                            nextScale,
                            currentTranslateRef.current.x,
                            currentTranslateRef.current.y,
                            false
                        );
                    } else if (!isPinchingRef.current && currentScaleRef.current > 1.01) {
                        applyTransform(
                            currentScaleRef.current,
                            panStartOffsetRef.current.x + gs.dx,
                            panStartOffsetRef.current.y + gs.dy,
                            false
                        );
                    }
                },
                onPanResponderRelease: () => {
                    isPinchingRef.current = false;
                    pinchStartDistRef.current = 0;
                    if (currentScaleRef.current <= 1.03) {
                        resetZoom(true);
                    }
                },
            }),
        []
    );

    const webWheelProps: any =
        Platform.OS === 'web'
            ? {
                  onWheel: (e: any) => {
                      e?.preventDefault?.();
                      const delta = e?.deltaY < 0 ? 0.35 : -0.35;
                      stepZoom(delta);
                  },
              }
            : {};

    return (
        <Modal visible={visible && Boolean(uri)} transparent animationType="fade" onRequestClose={onClose}>
            <View style={styles.overlay} {...webWheelProps}>
                <View style={styles.topControls}>
                    <View style={styles.zoomBadge}>
                        <Text style={styles.zoomBadgeText}>{scaleLabel}</Text>
                    </View>
                    <View style={styles.controlGroup}>
                        <TouchableOpacity style={styles.ctrlBtn} onPress={() => stepZoom(-0.5)} accessibilityLabel="Zoom out">
                            <Minus size={18} color="#FFF" />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.ctrlBtn} onPress={() => stepZoom(0.5)} accessibilityLabel="Zoom in">
                            <Plus size={18} color="#FFF" />
                        </TouchableOpacity>
                        <TouchableOpacity style={styles.ctrlBtn} onPress={() => resetZoom(true)} accessibilityLabel="Reset zoom">
                            <RotateCcw size={17} color="#FFF" />
                        </TouchableOpacity>
                        <TouchableOpacity style={[styles.ctrlBtn, styles.closeBtn]} onPress={onClose} accessibilityLabel="Close image">
                            <X size={20} color="#FFF" />
                        </TouchableOpacity>
                    </View>
                </View>

                <View style={styles.stage} {...panResponder.panHandlers}>
                    {!!uri && (
                        <Animated.View
                            style={[
                                styles.imageWrap,
                                {
                                    transform: [
                                        { translateX: translateXAnim },
                                        { translateY: translateYAnim },
                                        { scale: scaleAnim },
                                    ],
                                },
                            ]}
                        >
                            <Image source={{ uri }} style={styles.image} resizeMode="contain" />
                        </Animated.View>
                    )}
                </View>

                <Text style={styles.hint}>Pinch, double-tap, or use +/- to zoom</Text>
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.95)',
        justifyContent: 'space-between',
        paddingTop: Platform.OS === 'web' ? 18 : 46,
        paddingBottom: 24,
        paddingHorizontal: 16,
    },
    topControls: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        zIndex: 20,
    },
    zoomBadge: {
        backgroundColor: 'rgba(255,255,255,0.14)',
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 12,
    },
    zoomBadgeText: {
        color: '#FFF',
        fontSize: 12,
        fontWeight: '700',
    },
    controlGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    ctrlBtn: {
        width: 38,
        height: 38,
        borderRadius: 19,
        backgroundColor: 'rgba(255,255,255,0.16)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    closeBtn: {
        backgroundColor: 'rgba(239,68,68,0.85)',
        marginLeft: 4,
    },
    stage: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        overflow: 'hidden',
    },
    imageWrap: {
        width: '100%',
        height: '100%',
        justifyContent: 'center',
        alignItems: 'center',
    },
    image: {
        width: '100%',
        height: '100%',
    },
    hint: {
        color: 'rgba(255,255,255,0.55)',
        fontSize: 12,
        textAlign: 'center',
    },
});
