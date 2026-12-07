export type InterstitialShowResult = 'closed' | 'unavailable';

export async function initializeMobileAds(): Promise<void> {
    // Web uses fallback sponsored UI inside ComplaintAdModal
}

export function preloadInterstitialAd(): void {
    // No-op on web
}

export async function showInterstitialAd(): Promise<InterstitialShowResult> {
    return 'unavailable';
}
