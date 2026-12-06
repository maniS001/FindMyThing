export function combineDateAndTime(date: Date, timeStr?: string | null): string {
    const datePart = date.toISOString().split('T')[0];
    const cleanTime = (timeStr || '').trim();
    return cleanTime ? `${datePart} ${cleanTime}` : datePart;
}

export function splitDateAndTime(rawValue?: string | null): { date: Date; time: string } {
    const str = String(rawValue || '').trim();
    if (!str) {
        return { date: new Date(), time: '' };
    }
    // Matches YYYY-MM-DD optionally followed by time like "14:30" or "02:30 PM"
    const match = str.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(.+))?$/);
    if (match) {
        const parsedDate = new Date(`${match[1]}T12:00:00`);
        return {
            date: Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate,
            time: (match[2] || '').trim(),
        };
    }
    const fallback = new Date(str);
    return {
        date: Number.isNaN(fallback.getTime()) ? new Date() : fallback,
        time: '',
    };
}

export function formatTimeDisplay(dateObj: Date): string {
    return dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function parseTimeToDate(timeStr: string): Date {
    const base = new Date();
    const clean = (timeStr || '').trim();
    if (!clean) return base;
    const ampmMatch = clean.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (ampmMatch) {
        let h = parseInt(ampmMatch[1], 10);
        const m = parseInt(ampmMatch[2], 10);
        const meridiem = ampmMatch[3].toUpperCase();
        if (meridiem === 'PM' && h < 12) h += 12;
        if (meridiem === 'AM' && h === 12) h = 0;
        base.setHours(h, m, 0, 0);
        return base;
    }
    const h24Match = clean.match(/^(\d{1,2}):(\d{2})$/);
    if (h24Match) {
        base.setHours(parseInt(h24Match[1], 10), parseInt(h24Match[2], 10), 0, 0);
        return base;
    }
    return base;
}

export function toHtml24Time(timeStr: string): string {
    if (!timeStr) return '';
    const d = parseTimeToDate(timeStr);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}
