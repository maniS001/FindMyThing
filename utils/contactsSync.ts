import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Contacts from 'expo-contacts';
import { Platform } from 'react-native';
import { API_URL } from '../constants/api';

const CONTACTS_PROMPTED_KEY = 'findmything_contacts_sync_prompted';
const CONTACTS_DIGEST_KEY = 'findmything_last_contacts_digest';
const CONTACTS_LAST_SYNC_AT_KEY = 'findmything_last_contacts_sync_at';
const CONTACTS_SYNC_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_CONTACT_HASHES = 2000;

// Pure-TypeScript SHA-256 returning lowercase hex (matches Node crypto.createHash('sha256'))
const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(input: string): string {
    const utf8 = unescape(encodeURIComponent(input));
    const msgLen = utf8.length;
    const words: number[] = [];
    for (let i = 0; i < msgLen; i++) {
        words[i >> 2] |= (utf8.charCodeAt(i) & 0xff) << (24 - (i % 4) * 8);
    }
    words[msgLen >> 2] |= 0x80 << (24 - (msgLen % 4) * 8);
    const totalWords = (((msgLen + 8) >> 6) + 1) * 16;
    while (words.length < totalWords - 1) words.push(0);
    words[totalWords - 2] = Math.floor((msgLen * 8) / 0x100000000);
    words[totalWords - 1] = (msgLen * 8) >>> 0;

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let offset = 0; offset < words.length; offset += 16) {
        for (let i = 0; i < 16; i++) w[i] = words[offset + i] >>> 0;
        for (let i = 16; i < 64; i++) {
            const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
            const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i++) {
            const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
            const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
        .map((v) => v.toString(16).padStart(8, '0'))
        .join('');
}

export function getContactPhoneHashCandidates(rawPhone?: string | null): string[] {
    if (!rawPhone || typeof rawPhone !== 'string') return [];
    const digits = rawPhone.replace(/\D/g, '');
    if (digits.length < 7) return [];
    const out = [sha256Hex(`findmything_contact:${digits}`)];
    if (digits.length >= 10) {
        const last10 = digits.slice(-10);
        if (last10 !== digits) {
            out.push(sha256Hex(`findmything_contact:${last10}`));
        }
    }
    return out;
}

export async function syncDeviceContactsToServer(
    authToken: string,
    options: { requestPermission?: boolean } = {}
): Promise<void> {
    if (Platform.OS === 'web' || !authToken) return;
    try {
        let perm = await Contacts.getPermissionsAsync();
        if (perm.status !== 'granted' && options.requestPermission) {
            const alreadyPrompted = await AsyncStorage.getItem(CONTACTS_PROMPTED_KEY);
            if (!alreadyPrompted) {
                await AsyncStorage.setItem(CONTACTS_PROMPTED_KEY, '1');
                perm = await Contacts.requestPermissionsAsync();
            }
        }
        if (perm.status !== 'granted') return;

        // Avoid expensive full address-book scans on every app resume
        if (!options.requestPermission) {
            const lastAtRaw = await AsyncStorage.getItem(CONTACTS_LAST_SYNC_AT_KEY);
            const lastAt = lastAtRaw ? Number(lastAtRaw) : 0;
            if (lastAt && Date.now() - lastAt < CONTACTS_SYNC_COOLDOWN_MS) {
                return;
            }
        }

        const { data } = await Contacts.getContactsAsync({
            fields: [Contacts.Fields.PhoneNumbers],
        });
        const hashes = new Set<string>();
        const list = data || [];
        for (let idx = 0; idx < list.length; idx++) {
            const contact = list[idx];
            for (const numObj of contact.phoneNumbers || []) {
                for (const h of getContactPhoneHashCandidates(numObj?.number)) {
                    hashes.add(h);
                    if (hashes.size >= MAX_CONTACT_HASHES) break;
                }
                if (hashes.size >= MAX_CONTACT_HASHES) break;
            }
            if (hashes.size >= MAX_CONTACT_HASHES) break;
            // Yield periodically so the JS thread and GC stay responsive on Android
            if (idx > 0 && idx % 100 === 0) {
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        }

        const sortedHashes = Array.from(hashes).sort();
        // Lightweight digest (avoids allocating a giant joined string for pure-JS SHA-256)
        let checksum = 2166136261;
        for (let i = 0; i < sortedHashes.length; i++) {
            const s = sortedHashes[i];
            for (let j = 0; j < s.length; j += 4) {
                checksum ^= s.charCodeAt(j);
                checksum = Math.imul(checksum, 16777619) >>> 0;
            }
        }
        const digest = `${authToken.slice(-8)}:${sortedHashes.length}:${checksum.toString(16)}`;
        const prevDigest = await AsyncStorage.getItem(CONTACTS_DIGEST_KEY);
        if (prevDigest === digest) {
            await AsyncStorage.setItem(CONTACTS_LAST_SYNC_AT_KEY, String(Date.now()));
            return;
        }

        const res = await fetch(`${API_URL}/users/me/contacts-sync`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ phoneHashes: sortedHashes }),
        });
        if (res.ok) {
            await AsyncStorage.setItem(CONTACTS_DIGEST_KEY, digest);
            await AsyncStorage.setItem(CONTACTS_LAST_SYNC_AT_KEY, String(Date.now()));
        }
    } catch (err) {
        console.warn('[ContactsSync] Failed to sync phonebook hashes:', err);
    }
}
