import {
    CHAT_PAYLOAD_PREFIX,
    buildGoogleMapsUrl,
    encodeChatMessagePayload,
    formatChatMessagePreview,
    parseChatMessageContent,
} from '../utils/chatMessagePayload';
import { summarizeChatMessageContent } from '../backend/src/chatPayload';

describe('chatMessagePayload helpers', () => {
    it('passes plain text messages through unchanged', () => {
        const parsed = parseChatMessageContent('Meet me near the gate');
        expect(parsed).toEqual({ kind: 'text', text: 'Meet me near the gate' });
        expect(formatChatMessagePreview('Meet me near the gate')).toBe('Meet me near the gate');
        expect(summarizeChatMessageContent('Meet me near the gate')).toBe('Meet me near the gate');
    });

    it('encodes and decodes image attachments with optional captions', () => {
        const encoded = encodeChatMessagePayload({
            kind: 'image',
            uri: 'data:image/jpeg;base64,/9j/4AAQ',
            caption: 'Found near bus stop',
        });
        expect(encoded.startsWith(CHAT_PAYLOAD_PREFIX)).toBe(true);

        const parsed = parseChatMessageContent(encoded);
        expect(parsed).toEqual({
            kind: 'image',
            uri: 'data:image/jpeg;base64,/9j/4AAQ',
            caption: 'Found near bus stop',
        });
        expect(formatChatMessagePreview(encoded)).toBe('📷 Photo: Found near bus stop');
        expect(summarizeChatMessageContent(encoded)).toBe('📷 Photo: Found near bus stop');
    });

    it('summarizes image attachments without captions cleanly', () => {
        const encoded = encodeChatMessagePayload({
            kind: 'image',
            uri: 'data:image/jpeg;base64,/9j/4AAQ',
        });
        expect(formatChatMessagePreview(encoded)).toBe('📷 Photo');
        expect(summarizeChatMessageContent(encoded)).toBe('📷 Sent a photo');
    });

    it('encodes and decodes location pins and formats Google Maps URLs', () => {
        const encoded = encodeChatMessagePayload({
            kind: 'location',
            latitude: 11.3001,
            longitude: 76.9362,
            label: 'Nearby Mettupalayam Bus Stop',
        });
        const parsed = parseChatMessageContent(encoded);
        expect(parsed).toEqual({
            kind: 'location',
            latitude: 11.3001,
            longitude: 76.9362,
            label: 'Nearby Mettupalayam Bus Stop',
            caption: undefined,
        });
        expect(formatChatMessagePreview(encoded)).toBe('📍 Nearby Mettupalayam Bus Stop');
        expect(summarizeChatMessageContent(encoded)).toBe('📍 Location: Nearby Mettupalayam Bus Stop');
        expect(buildGoogleMapsUrl(11.3001, 76.9362)).toBe(
            'https://www.google.com/maps/search/?api=1&query=11.3001%2C76.9362'
        );
    });

    it('falls back to plain text on malformed payload JSON', () => {
        const bad = `${CHAT_PAYLOAD_PREFIX}{not-valid-json`;
        expect(parseChatMessageContent(bad)).toEqual({ kind: 'text', text: bad });
    });

    it('encodes and parses text messages with quoted reply reference', () => {
        const encoded = encodeChatMessagePayload({
            kind: 'text',
            text: 'Yes, I can meet at 5 PM',
            replyTo: {
                messageId: 'msg-123',
                senderId: 'user-1',
                senderName: 'John',
                preview: 'Are you available today?',
            },
        });
        expect(encoded.startsWith(CHAT_PAYLOAD_PREFIX)).toBe(true);
        expect(parseChatMessageContent(encoded)).toEqual({
            kind: 'text',
            text: 'Yes, I can meet at 5 PM',
            replyTo: {
                messageId: 'msg-123',
                senderId: 'user-1',
                senderName: 'John',
                preview: 'Are you available today?',
            },
        });
        expect(formatChatMessagePreview(encoded)).toBe('Yes, I can meet at 5 PM');
        expect(summarizeChatMessageContent(encoded)).toBe('Yes, I can meet at 5 PM');
    });
});
