import { Platform, StyleSheet, Text, TextInput } from 'react-native';

function resolveJakartaFont(weight: any): string {
    const w = String(weight ?? '400').toLowerCase();
    if (w === 'bold' || w === '700' || w === '800' || w === '900') {
        return 'PlusJakartaSans_700Bold';
    }
    if (w === '600' || w === 'semibold') {
        return 'PlusJakartaSans_600SemiBold';
    }
    if (w === '500' || w === 'medium') {
        return 'PlusJakartaSans_500Medium';
    }
    return 'PlusJakartaSans_400Regular';
}

const ANDROID_FONT_STYLES: Record<string, { fontFamily: string; fontWeight: undefined }> = {
    PlusJakartaSans_400Regular: { fontFamily: 'PlusJakartaSans_400Regular', fontWeight: undefined },
    PlusJakartaSans_500Medium: { fontFamily: 'PlusJakartaSans_500Medium', fontWeight: undefined },
    PlusJakartaSans_600SemiBold: { fontFamily: 'PlusJakartaSans_600SemiBold', fontWeight: undefined },
    PlusJakartaSans_700Bold: { fontFamily: 'PlusJakartaSans_700Bold', fontWeight: undefined },
};
const IOS_FONT_STYLES: Record<string, { fontFamily: string }> = {
    PlusJakartaSans_400Regular: { fontFamily: 'PlusJakartaSans_400Regular' },
    PlusJakartaSans_500Medium: { fontFamily: 'PlusJakartaSans_500Medium' },
    PlusJakartaSans_600SemiBold: { fontFamily: 'PlusJakartaSans_600SemiBold' },
    PlusJakartaSans_700Bold: { fontFamily: 'PlusJakartaSans_700Bold' },
};
const WEB_FONT_STYLE = { fontFamily: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif" };

function withAppFontStyle(rawStyle: any) {
    if (!rawStyle) {
        if (Platform.OS === 'web') return WEB_FONT_STYLE;
        return Platform.OS === 'android'
            ? ANDROID_FONT_STYLES.PlusJakartaSans_400Regular
            : IOS_FONT_STYLES.PlusJakartaSans_400Regular;
    }
    if (!Array.isArray(rawStyle) && typeof rawStyle === 'object' && rawStyle.fontFamily) {
        return rawStyle;
    }
    if (Platform.OS === 'web') {
        const flat: any = Array.isArray(rawStyle) ? StyleSheet.flatten(rawStyle) : rawStyle;
        if (flat?.fontFamily) return rawStyle;
        return [rawStyle, WEB_FONT_STYLE];
    }
    const flat: any = Array.isArray(rawStyle) ? StyleSheet.flatten(rawStyle) : rawStyle;
    if (flat?.fontFamily) {
        return rawStyle;
    }
    const fontFamily = resolveJakartaFont(flat?.fontWeight);
    // Reuse pre-allocated font style objects to cut per-render GC pressure
    return [rawStyle, Platform.OS === 'android' ? ANDROID_FONT_STYLES[fontFamily] : IOS_FONT_STYLES[fontFamily]];
}

let patched = false;

/**
 * Applies Plus Jakarta Sans globally to React Native Text and TextInput components
 * without touching explicit monospace/icon font overrides.
 */
export function applyGlobalTypography() {
    if (patched) return;
    patched = true;

    try {
        const TextAny = Text as any;
        if (typeof TextAny?.render === 'function') {
            const origTextRender = TextAny.render;
            TextAny.render = function (props: any, ref: any) {
                return origTextRender.call(this, { ...props, style: withAppFontStyle(props?.style) }, ref);
            };
        }

        const InputAny = TextInput as any;
        if (typeof InputAny?.render === 'function') {
            const origInputRender = InputAny.render;
            InputAny.render = function (props: any, ref: any) {
                return origInputRender.call(this, { ...props, style: withAppFontStyle(props?.style) }, ref);
            };
        }
    } catch {
        // Fallback cleanly to component-level fontFamily styling
    }
}
