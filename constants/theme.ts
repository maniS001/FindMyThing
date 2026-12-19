/**
 * Below are the colors that are used in the app. The colors are defined in the light and dark mode.
 * There are many other ways to style your app. For example, [Nativewind](https://www.nativewind.dev/), [Tamagui](https://tamagui.dev/), [unistyles](https://reactnativeunistyles.vercel.app), etc.
 */

import { Platform } from 'react-native';

const tintColorLight = '#0a7ea4';
const tintColorDark = '#fff';

export const Colors = {
  light: {
    text: '#11181C',
    background: '#fff',
    tint: tintColorLight,
    icon: '#687076',
    tabIconDefault: '#687076',
    tabIconSelected: tintColorLight,
  },
  dark: {
    text: '#ECEDEE',
    background: '#151718',
    tint: tintColorDark,
    icon: '#9BA1A6',
    tabIconDefault: '#9BA1A6',
    tabIconSelected: tintColorDark,
  },
};

export const AppFonts = {
  regular: Platform.OS === 'web' ? "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif" : 'PlusJakartaSans_400Regular',
  medium: Platform.OS === 'web' ? "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif" : 'PlusJakartaSans_500Medium',
  semibold: Platform.OS === 'web' ? "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif" : 'PlusJakartaSans_600SemiBold',
  bold: Platform.OS === 'web' ? "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif" : 'PlusJakartaSans_700Bold',
  mono: Platform.OS === 'web' ? "'IBM Plex Mono', monospace" : 'monospace',
};

export const Fonts = Platform.select({
  ios: {
    sans: 'PlusJakartaSans_400Regular',
    serif: 'ui-serif',
    rounded: 'PlusJakartaSans_600SemiBold',
    mono: 'ui-monospace',
  },
  default: {
    sans: 'PlusJakartaSans_400Regular',
    serif: 'serif',
    rounded: 'PlusJakartaSans_600SemiBold',
    mono: 'monospace',
  },
  web: {
    sans: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    serif: "Georgia, 'Times New Roman', serif",
    rounded: "'Plus Jakarta Sans', sans-serif",
    mono: "'IBM Plex Mono', SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  },
});
