import { API_URL } from '../constants/api';

export interface IceConfiguration {
    iceServers: Array<{
        urls: string | string[];
        username?: string;
        credential?: string;
    }>;
    iceCandidatePoolSize?: number;
    bundlePolicy?: 'max-bundle' | 'balanced' | 'max-compat';
}

const DEFAULT_FALLBACK_ICE_SERVERS: IceConfiguration['iceServers'] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
];

let cachedServers: IceConfiguration['iceServers'] | null = null;
let cachedAt = 0;

/**
 * Fetch STUN + TURN servers from the backend so calls traverse symmetric/carrier NATs.
 * Uses a fast timeout and short in-memory cache so call setup never stalls.
 */
export async function fetchIceConfiguration(): Promise<IceConfiguration> {
    if (cachedServers && Date.now() - cachedAt < 5 * 60 * 1000) {
        return {
            iceServers: cachedServers,
            iceCandidatePoolSize: 4,
            bundlePolicy: 'max-bundle',
        };
    }

    try {
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), 1800) : null;
        const res = await fetch(`${API_URL}/calls/ice-servers`, {
            ...(controller ? { signal: controller.signal } : {}),
        });
        if (timer) clearTimeout(timer);

        if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
                cachedServers = data.iceServers;
                cachedAt = Date.now();
                return {
                    iceServers: data.iceServers,
                    iceCandidatePoolSize: 4,
                    bundlePolicy: 'max-bundle',
                };
            }
        }
    } catch {
        // Fallback silently to Google STUN if server is unreachable
    }

    return {
        iceServers: cachedServers || DEFAULT_FALLBACK_ICE_SERVERS,
        iceCandidatePoolSize: 4,
        bundlePolicy: 'max-bundle',
    };
}
