const CHAT_PAYLOAD_PREFIX = '__FINDMYTHING_MSG__:';

/**
 * Summarize structured media/location chat payloads into human-readable notification text.
 */
export function summarizeChatMessageContent(raw: unknown, maxLength = 100): string {
    const text = typeof raw === 'string' ? raw : '';
    if (!text.startsWith(CHAT_PAYLOAD_PREFIX)) {
        return text.length > maxLength ? `${text.slice(0, Math.max(0, maxLength - 3))}...` : text;
    }

    let summary = text;
    try {
        const parsed = JSON.parse(text.slice(CHAT_PAYLOAD_PREFIX.length));
        if (parsed?.kind === 'text' && typeof parsed.text === 'string') {
            summary = parsed.text;
        } else if (parsed?.kind === 'image') {
            const caption = typeof parsed.caption === 'string' ? parsed.caption.trim() : '';
            summary = caption ? `📷 Photo: ${caption}` : '📷 Sent a photo';
        } else if (parsed?.kind === 'location') {
            const label = typeof parsed.label === 'string' ? parsed.label.trim() : '';
            summary = label ? `📍 Location: ${label}` : '📍 Shared a location';
        }
    } catch {
        // Keep raw text fallback for malformed payloads
    }

    return summary.length > maxLength ? `${summary.slice(0, Math.max(0, maxLength - 3))}...` : summary;
}
