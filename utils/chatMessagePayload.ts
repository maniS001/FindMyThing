export const CHAT_PAYLOAD_PREFIX = '__FINDMYTHING_MSG__:';

export type ChatMessageAttachment =
    | { kind: 'text'; text: string }
    | { kind: 'image'; uri: string; caption?: string }
    | { kind: 'location'; latitude: number; longitude: number; label: string; caption?: string };

/**
 * Encode a media or location attachment into a backwards-compatible string stored in Message.content.
 */
export function encodeChatMessagePayload(
    attachment: Exclude<ChatMessageAttachment, { kind: 'text' }>
): string {
    return `${CHAT_PAYLOAD_PREFIX}${JSON.stringify(attachment)}`;
}

/**
 * Parse a stored or incoming Message.content value into a structured attachment or plain text.
 */
export function parseChatMessageContent(raw: string): ChatMessageAttachment {
    if (typeof raw !== 'string') {
        return { kind: 'text', text: '' };
    }
    if (!raw.startsWith(CHAT_PAYLOAD_PREFIX)) {
        return { kind: 'text', text: raw };
    }

    try {
        const parsed = JSON.parse(raw.slice(CHAT_PAYLOAD_PREFIX.length));
        if (parsed?.kind === 'image' && typeof parsed.uri === 'string' && parsed.uri.length > 0) {
            return {
                kind: 'image',
                uri: parsed.uri,
                caption: typeof parsed.caption === 'string' && parsed.caption.trim()
                    ? parsed.caption.trim()
                    : undefined,
            };
        }
        if (
            parsed?.kind === 'location' &&
            typeof parsed.latitude === 'number' &&
            Number.isFinite(parsed.latitude) &&
            typeof parsed.longitude === 'number' &&
            Number.isFinite(parsed.longitude)
        ) {
            return {
                kind: 'location',
                latitude: parsed.latitude,
                longitude: parsed.longitude,
                label: typeof parsed.label === 'string' && parsed.label.trim()
                    ? parsed.label.trim()
                    : `Location (${parsed.latitude.toFixed(4)}, ${parsed.longitude.toFixed(4)})`,
                caption: typeof parsed.caption === 'string' && parsed.caption.trim()
                    ? parsed.caption.trim()
                    : undefined,
            };
        }
    } catch {
        // Fall through to plain text if payload JSON is malformed
    }

    return { kind: 'text', text: raw };
}

/**
 * Format a compact single-line preview suitable for inbox rows and notifications.
 */
export function formatChatMessagePreview(raw: string, maxLength = 90): string {
    const parsed = parseChatMessageContent(raw);
    let summary = '';
    if (parsed.kind === 'image') {
        summary = parsed.caption ? `📷 Photo: ${parsed.caption}` : '📷 Photo';
    } else if (parsed.kind === 'location') {
        summary = `📍 ${parsed.label}`;
    } else {
        summary = parsed.text;
    }

    if (summary.length > maxLength) {
        return `${summary.slice(0, Math.max(0, maxLength - 3))}...`;
    }
    return summary;
}

/**
 * Build a universal Google Maps URL for opening a shared coordinate pin.
 */
export function buildGoogleMapsUrl(latitude: number, longitude: number): string {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latitude},${longitude}`)}`;
}
