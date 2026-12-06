import {
    combineDateAndTime,
    splitDateAndTime,
    parseTimeToDate,
    toHtml24Time,
} from '../utils/dateTimeHelpers';

describe('dateTimeHelpers', () => {
    test('combineDateAndTime omits empty time', () => {
        const d = new Date('2026-12-05T12:00:00Z');
        expect(combineDateAndTime(d, '')).toBe('2026-12-05');
        expect(combineDateAndTime(d, '   ')).toBe('2026-12-05');
        expect(combineDateAndTime(d, null)).toBe('2026-12-05');
    });

    test('combineDateAndTime appends non-empty time', () => {
        const d = new Date('2026-12-05T12:00:00Z');
        expect(combineDateAndTime(d, '02:30 PM')).toBe('2026-12-05 02:30 PM');
        expect(combineDateAndTime(d, '14:45')).toBe('2026-12-05 14:45');
    });

    test('splitDateAndTime parses date-only and date-with-time strings', () => {
        const dateOnly = splitDateAndTime('2026-11-20');
        expect(dateOnly.date.getFullYear()).toBe(2026);
        expect(dateOnly.date.getMonth()).toBe(10);
        expect(dateOnly.date.getDate()).toBe(20);
        expect(dateOnly.time).toBe('');

        const withTime = splitDateAndTime('2026-11-20 06:15 PM');
        expect(withTime.date.getFullYear()).toBe(2026);
        expect(withTime.date.getMonth()).toBe(10);
        expect(withTime.date.getDate()).toBe(20);
        expect(withTime.time).toBe('06:15 PM');
    });

    test('parseTimeToDate and toHtml24Time convert 12h and 24h strings cleanly', () => {
        const pmDate = parseTimeToDate('02:30 PM');
        expect(pmDate.getHours()).toBe(14);
        expect(pmDate.getMinutes()).toBe(30);

        const midnight = parseTimeToDate('12:05 AM');
        expect(midnight.getHours()).toBe(0);
        expect(midnight.getMinutes()).toBe(5);

        expect(toHtml24Time('09:45 PM')).toBe('21:45');
        expect(toHtml24Time('12:00 PM')).toBe('12:00');
        expect(toHtml24Time('')).toBe('');
    });
});
