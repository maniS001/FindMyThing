import { AD_CONFIG } from '../constants/ads';

export type InterstitialShowResult = 'closed' | 'unavailable';

let initialized = false;
let currentAd: any = null;
let isLoaded = false;
let isLoading = false;

function getAdsModule(): any {
    try {
        return require('react-native-google-mobile-ads');
    } catch {
        return null;
    }
}

function getInterstitialUnitId(adsMod: any): string {
    if (typeof __DEV__ !== 'undefined' && __DEV__ && adsMod?.TestIds?.INTERSTITIAL) {
        return adsMod.TestIds.INTERSTITIAL;
    }
    return AD_CONFIG.admobInterstitialUnitId || adsMod?.TestIds?.INTERSTITIAL || '';
}

export async function initializeMobileAds(): Promise<void> {
    if (initialized || !AD_CONFIG.enabled) return;
    const adsMod = getAdsModule();
    if (!adsMod?.default) return;
    try {
        await adsMod.default().initialize();
        initialized = true;
        preloadInterstitialAd();
    } catch (err) {
        console.warn('[AdMob] Initialization failed:', err);
    }
}

export function preloadInterstitialAd(): void {
    if (!AD_CONFIG.enabled || isLoading || isLoaded) return;
    const adsMod = getAdsModule();
    if (!adsMod?.InterstitialAd || !adsMod?.AdEventType) return;

    const unitId = getInterstitialUnitId(adsMod);
    if (!unitId) return;

    try {
        isLoading = true;
        const ad = adsMod.InterstitialAd.createForAdRequest(unitId, {
            requestNonPersonalizedAdsOnly: false,
        });
        const unsubLoaded = ad.addAdEventListener(adsMod.AdEventType.LOADED, () => {
            isLoaded = true;
            isLoading = false;
            unsubLoaded();
        });
        const unsubError = ad.addAdEventListener(adsMod.AdEventType.ERROR, () => {
            isLoaded = false;
            isLoading = false;
            currentAd = null;
            unsubLoaded();
            unsubError();
        });
        currentAd = ad;
        ad.load();
    } catch {
        isLoaded = false;
        isLoading = false;
        currentAd = null;
    }
}

export async function showInterstitialAd(waitTimeoutMs = 2000): Promise<InterstitialShowResult> {
    if (!AD_CONFIG.enabled) return 'unavailable';
    const adsMod = getAdsModule();
    if (!adsMod?.InterstitialAd || !adsMod?.AdEventType) return 'unavailable';

    if (!initialized) {
        await initializeMobileAds();
    }

    const showLoadedAd = (adInstance: any): Promise<InterstitialShowResult> =>
        new Promise((resolve) => {
            let settled = false;
            const finish = (res: InterstitialShowResult) => {
                if (settled) return;
                settled = true;
                isLoaded = false;
                currentAd = null;
                preloadInterstitialAd();
                resolve(res);
            };
            try {
                const unsubClosed = adInstance.addAdEventListener(adsMod.AdEventType.CLOSED, () => {
                    unsubClosed();
                    unsubErr();
                    finish('closed');
                });
                const unsubErr = adInstance.addAdEventListener(adsMod.AdEventType.ERROR, () => {
                    unsubClosed();
                    unsubErr();
                    finish('unavailable');
                });
                adInstance.show();
            } catch {
                finish('unavailable');
            }
        });

    if (isLoaded && currentAd) {
        return showLoadedAd(currentAd);
    }

    const unitId = getInterstitialUnitId(adsMod);
    if (!unitId) return 'unavailable';

    return new Promise((resolve) => {
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const ad = currentAd || adsMod.InterstitialAd.createForAdRequest(unitId);

        const cleanupAndResolve = (res: InterstitialShowResult) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            unsubLoaded();
            unsubError();
            if (res === 'closed') {
                isLoaded = false;
                currentAd = null;
                preloadInterstitialAd();
            }
            resolve(res);
        };

        const unsubLoaded = ad.addAdEventListener(adsMod.AdEventType.LOADED, async () => {
            if (settled) return;
            if (timer) clearTimeout(timer);
            unsubLoaded();
            unsubError();
            settled = true;
            const res = await showLoadedAd(ad);
            resolve(res);
        });

        const unsubError = ad.addAdEventListener(adsMod.AdEventType.ERROR, () => {
            cleanupAndResolve('unavailable');
        });

        timer = setTimeout(() => {
            cleanupAndResolve('unavailable');
        }, waitTimeoutMs);

        if (!isLoading) {
            try {
                isLoading = true;
                currentAd = ad;
                ad.load();
            } catch {
                cleanupAndResolve('unavailable');
            }
        }
    });
}
