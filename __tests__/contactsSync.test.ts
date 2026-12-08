import crypto from 'crypto';
import { getContactPhoneHashCandidates, sha256Hex } from '../utils/contactsSync';

jest.mock('expo-contacts', () => ({
    getPermissionsAsync: jest.fn(),
    requestPermissionsAsync: jest.fn(),
    getContactsAsync: jest.fn(),
    Fields: { PhoneNumbers: 'phoneNumbers' },
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
    getItem: jest.fn(),
    setItem: jest.fn(),
}));

describe('contactsSync hashing parity with Node crypto', () => {
    it('produces exact SHA-256 hex digests matching Node crypto', () => {
        const samples = [
            'findmything_contact:9876543210',
            'findmything_contact:919876543210',
            'hello world',
            '',
            'unicode-✓-тест',
        ];
        for (const s of samples) {
            const expected = crypto.createHash('sha256').update(s, 'utf8').digest('hex');
            expect(sha256Hex(s)).toBe(expected);
        }
    });

    it('matches E.164, spaced, 0-prefixed, and 10-digit phone numbers via shared last-10 hash', () => {
        const dbPhoneHashes = getContactPhoneHashCandidates('+919876543210');
        const localSavedHashes = getContactPhoneHashCandidates('098765 43210');
        const plain10Hashes = getContactPhoneHashCandidates('9876543210');

        expect(dbPhoneHashes.some((h) => localSavedHashes.includes(h))).toBe(true);
        expect(dbPhoneHashes.some((h) => plain10Hashes.includes(h))).toBe(true);
    });

    it('ignores short or non-phone strings', () => {
        expect(getContactPhoneHashCandidates('12345')).toEqual([]);
        expect(getContactPhoneHashCandidates('')).toEqual([]);
    });
});
