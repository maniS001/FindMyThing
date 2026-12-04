// Backend v2.3 - WebRTC Signaling, In-App Chat, Push Notifications, AI Validation
import { GoogleGenerativeAI } from '@google/generative-ai';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import * as http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { OAuth2Client } from 'google-auth-library';
import jwt from 'jsonwebtoken';
import svgCaptcha from 'svg-captcha';
import { v4 as uuidv4 } from 'uuid';
import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getMessaging } from 'firebase-admin/messaging';
import { findMatchingComplaints } from './matching';
import { summarizeChatMessageContent } from './chatPayload';

// Load environment variables
dotenv.config();

const app = express();
const httpServer = http.createServer(app);
const prisma = new PrismaClient();
const port = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || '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';

// ====== WebSocket Signaling Server ======
const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

// Map userId -> Set of active WebSocket clients (supports multiple tabs / mobile reconnection)
const wsClients = new Map<string, Set<WebSocket>>();

// In-memory ICE candidate buffer per conversation/call so offline receivers answering via push get ICE candidates
const pendingCallIceMap = new Map<string, any[]>();

const wsBroadcastToUser = (userId: string, payload: object) => {
    const clients = wsClients.get(userId);
    if (clients) {
        const json = JSON.stringify(payload);
        for (const client of clients) {
            if (client.readyState === WebSocket.OPEN) {
                try { client.send(json); } catch {}
            }
        }
    }
};

wss.on('connection', (ws) => {
    let authenticatedUserId: string | null = null;

    ws.on('message', async (rawData) => {
        try {
            const msg = JSON.parse(rawData.toString());

            // PING / HEARTBEAT
            if (msg.type === 'PING') {
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({ type: 'PONG' }));
                }
                return;
            }

            // AUTH: client sends JWT token to identify itself
            if (msg.type === 'AUTH') {
                try {
                    const decoded: any = jwt.verify(msg.token, JWT_SECRET);
                    authenticatedUserId = decoded.id;
                    if (!wsClients.has(authenticatedUserId!)) {
                        wsClients.set(authenticatedUserId!, new Set());
                    }
                    wsClients.get(authenticatedUserId!)!.add(ws);
                    ws.send(JSON.stringify({ type: 'AUTH_OK' }));
                    console.log(`[WS] User ${authenticatedUserId} connected (active sockets: ${wsClients.get(authenticatedUserId!)!.size})`);
                } catch {
                    ws.send(JSON.stringify({ type: 'ERROR', error: 'Invalid token' }));
                }
                return;
            }

            if (!authenticatedUserId) {
                ws.send(JSON.stringify({ type: 'ERROR', error: 'Not authenticated' }));
                return;
            }

            const { type, conversationId, content, sdp, candidate } = msg;

            // Verify sender belongs to this conversation
            const conversation = await prisma.conversation.findFirst({
                where: {
                    id: conversationId,
                    OR: [{ initiatorId: authenticatedUserId }, { recipientId: authenticatedUserId }]
                }
            });
            if (!conversation) return;

            const otherUserId = conversation.initiatorId === authenticatedUserId
                ? conversation.recipientId
                : conversation.initiatorId;

            const senderUser = await prisma.user.findUnique({ where: { id: authenticatedUserId } });

            if (type === 'CHAT_MESSAGE') {
                // Persist message to DB
                const message = await prisma.message.create({
                    data: { content, conversationId, senderId: authenticatedUserId! }
                });
                // Update conversation timestamp
                await prisma.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });

                const recipientSockets = wsClients.get(otherUserId);
                const hasOpenSocket = recipientSockets && Array.from(recipientSockets).some(s => s.readyState === WebSocket.OPEN);

                const payload = {
                    type: 'CHAT_MESSAGE',
                    conversationId,
                    messageId: message.id,
                    content,
                    senderId: authenticatedUserId,
                    senderName: senderUser?.name,
                    createdAt: message.createdAt,
                    delivered: !!hasOpenSocket,
                    read: false
                };

                // Send to sender (with delivered status if recipient has active socket)
                ws.send(JSON.stringify(payload));
                // Send to receiver
                wsBroadcastToUser(otherUserId, payload);

                const notifPreview = summarizeChatMessageContent(content, 80);
                const pushPreview = summarizeChatMessageContent(content, 100);

                // Create persistent in-app notification in DB for recipient
                try {
                    await prisma.notification.create({
                        data: {
                            userId: otherUserId,
                            title: `New message from ${senderUser?.name || 'Someone'}`,
                            message: notifPreview,
                            type: 'CHAT_MESSAGE',
                            payload: JSON.stringify({
                                conversationId,
                                senderId: authenticatedUserId,
                                senderName: senderUser?.name
                            })
                        }
                    });
                } catch (notifErr) {
                    console.error('[Chat notification error]', notifErr);
                }

                // Always send Expo Push Notification so mobile notification drawer displays it
                try {
                    const recipient = await prisma.user.findUnique({ where: { id: otherUserId } });
                    if (recipient) {
                        await sendPushToUser(
                            recipient,
                            `New message from ${senderUser?.name || 'Someone'}`,
                            pushPreview,
                            { url: `/chat/${conversationId}`, type: 'CHAT_MESSAGE', conversationId }
                        );
                    }
                } catch (pushErr) {
                    console.error('[Message push notification error]', pushErr);
                }

            } else if (type === 'MESSAGE_DELIVERED') {
                wsBroadcastToUser(otherUserId, {
                    type: 'MESSAGE_DELIVERED',
                    conversationId,
                    messageId: msg.messageId
                });

            } else if (type === 'MESSAGE_READ') {
                await prisma.message.updateMany({
                    where: { conversationId, senderId: otherUserId, read: false },
                    data: { read: true }
                });
                wsBroadcastToUser(otherUserId, {
                    type: 'MESSAGES_READ',
                    conversationId,
                    readBy: authenticatedUserId
                });

            } else if (type === 'CALL_OFFER') {
                // End any previous pending calls for this conversation so re-calls work seamlessly
                await prisma.callRequest.updateMany({
                    where: { conversationId, status: 'PENDING' },
                    data: { status: 'ENDED', endedAt: new Date() }
                });
                pendingCallIceMap.delete(conversationId);

                // Create a call record storing the WebRTC offer SDP for offline/closed notification answer
                const callReq = await prisma.callRequest.create({
                    data: {
                        conversationId,
                        initiatorId: authenticatedUserId!,
                        recipientId: otherUserId,
                        status: 'PENDING',
                        sdp: sdp ? JSON.stringify(sdp) : null,
                        iceCandidates: '[]',
                    }
                });

                const callerName = senderUser?.name || 'Someone';

                // Broadcast to all active sockets of the recipient
                wsBroadcastToUser(otherUserId, {
                    type: 'CALL_INCOMING',
                    conversationId,
                    callRequestId: callReq.id,
                    sdp,
                    senderName: callerName,
                    senderId: authenticatedUserId
                });
                if (ws.readyState === WebSocket.OPEN) {
                    try {
                        ws.send(JSON.stringify({ type: 'CALL_OFFER_ACK', conversationId, callRequestId: callReq.id }));
                    } catch {}
                }

                // Create persistent in-app notification in DB
                try {
                    await prisma.notification.create({
                        data: {
                            userId: otherUserId,
                            title: `Call from ${callerName}`,
                            message: `Incoming call regarding your item. Tap to open.`,
                            type: 'INCOMING_CALL',
                            payload: JSON.stringify({ conversationId, senderId: authenticatedUserId, callRequestId: callReq.id })
                        }
                    });
                } catch {}

                // High-priority Push Notification with common ringtone channel for background / closed app users
                try {
                    const recipient = await prisma.user.findUnique({ where: { id: otherUserId } });
                    if (recipient) {
                        const callUrl = `/call/${conversationId}?otherName=${encodeURIComponent(callerName)}&isInitiator=false&callRequestId=${encodeURIComponent(callReq.id)}`;
                        await sendPushToUser(
                            recipient,
                            `📞 Incoming call from ${callerName}`,
                            'Tap to answer your FindMyThing call',
                            {
                                url: callUrl,
                                type: 'INCOMING_CALL',
                                conversationId,
                                callRequestId: callReq.id,
                                senderName: callerName,
                            },
                            { channelId: 'calls_v4', sound: 'ringtone.wav', categoryId: 'incoming_call' }
                        );
                        // Follow-up ring pulse after 10s if receiver still hasn't answered/rejected (helps wake closed phones)
                        setTimeout(async () => {
                            try {
                                const latest = await prisma.callRequest.findUnique({ where: { id: callReq.id } });
                                if (latest && latest.status === 'PENDING') {
                                    await sendPushToUser(
                                        recipient,
                                        `📞 Incoming call from ${callerName}`,
                                        'Ringing... Tap to answer',
                                        {
                                            url: callUrl,
                                            type: 'INCOMING_CALL',
                                            conversationId,
                                            callRequestId: callReq.id,
                                            senderName: callerName,
                                        },
                                        { channelId: 'calls_v4', sound: 'ringtone.wav', categoryId: 'incoming_call' }
                                    );
                                }
                            } catch {}
                        }, 10000);
                    }
                } catch (callPushErr) {
                    console.error('[Call push notification error]', callPushErr);
                }

            } else if (type === 'CALL_ANSWER') {
                await prisma.callRequest.updateMany({
                    where: { conversationId, recipientId: authenticatedUserId, status: 'PENDING' },
                    data: { status: 'ACCEPTED' }
                });
                wsBroadcastToUser(otherUserId, { type: 'CALL_ANSWER', conversationId, sdp, senderId: authenticatedUserId });

            } else if (type === 'ICE_CANDIDATE') {
                if (candidate) {
                    const list = pendingCallIceMap.get(conversationId) || [];
                    if (list.length < 50) {
                        list.push(candidate);
                        pendingCallIceMap.set(conversationId, list);
                    }
                }
                wsBroadcastToUser(otherUserId, { type: 'ICE_CANDIDATE', conversationId, candidate, senderId: authenticatedUserId });

            } else if (type === 'CALL_ENDED') {
                pendingCallIceMap.delete(conversationId);
                await prisma.callRequest.updateMany({ where: { conversationId, status: { in: ['PENDING', 'ACCEPTED'] } }, data: { status: 'ENDED', endedAt: new Date() } });
                wsBroadcastToUser(otherUserId, { type: 'CALL_ENDED', conversationId });
                try {
                    const peerUser = await prisma.user.findUnique({ where: { id: otherUserId } });
                    if (peerUser) {
                        await sendPushToUser(peerUser, 'Call ended', 'Call ended', {
                            type: 'CALL_CANCELLED',
                            conversationId,
                        }, { silentDataOnly: true });
                    }
                } catch {}

            } else if (type === 'CALL_REJECTED') {
                pendingCallIceMap.delete(conversationId);
                await prisma.callRequest.updateMany({ where: { conversationId, recipientId: authenticatedUserId, status: 'PENDING' }, data: { status: 'REJECTED', endedAt: new Date() } });
                wsBroadcastToUser(otherUserId, { type: 'CALL_REJECTED', conversationId });
            }

        } catch (err: any) {
            console.error('[WS] Error:', err);
        }
    });

    ws.on('close', () => {
        if (authenticatedUserId && wsClients.has(authenticatedUserId)) {
            const set = wsClients.get(authenticatedUserId)!;
            set.delete(ws);
            if (set.size === 0) {
                wsClients.delete(authenticatedUserId);
            }
            console.log(`[WS] User ${authenticatedUserId} socket closed (remaining: ${set.size})`);
        }
    });
});

// Initialize Firebase Admin
try {
    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
        const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
        initializeApp({
            credential: cert(serviceAccount)
        });
    } else {
        console.warn("FIREBASE_SERVICE_ACCOUNT env variable not found. Phone auth will fail. Please add it to your .env file as a JSON string.");
        initializeApp();
    }
} catch (error) {
    console.error("Firebase Admin initialization error:", error);
}

app.use(cors());
app.use(express.json({ limit: '50mb' }));

// Health Check Endpoints
app.get('/health', (req, res) => res.json({ status: 'ok', app: 'FindMyThing Backend', time: new Date() }));
app.get('/api/health', (req, res) => res.json({ status: 'ok', app: 'FindMyThing Backend', time: new Date() }));

// Helper function to calculate distance between two coordinates (Haversine formula)
function calculateDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371; // Earth's radius in km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function isValidExpoPushToken(token?: string | null): token is string {
    if (!token || typeof token !== 'string') return false;
    return token.startsWith('ExponentPushToken[') || token.startsWith('ExpoPushToken[');
}

function splitStoredToken(entry: string): { expoToken?: string; fcmToken?: string } {
    if (!entry || typeof entry !== 'string') return {};
    if (entry.includes('::fcm:')) {
        const [expoPart, fcmPart] = entry.split('::fcm:');
        return {
            expoToken: isValidExpoPushToken(expoPart) ? expoPart : undefined,
            fcmToken: fcmPart ? fcmPart.trim() : undefined,
        };
    }
    if (entry.startsWith('fcm:')) {
        const raw = entry.slice(4).trim();
        return raw ? { fcmToken: raw } : {};
    }
    if (isValidExpoPushToken(entry)) {
        return { expoToken: entry };
    }
    return {};
}

interface PushOptions {
    channelId?: string;
    sound?: string;
    categoryId?: string;
    silentDataOnly?: boolean;
}

async function sendDirectFcmNotification(fcmToken: string, title: string, body: string, data?: any, options?: PushOptions): Promise<boolean> {
    if (!fcmToken) return false;
    try {
        const safeData: Record<string, string> = {
            title: String(title || ''),
            message: String(body || ''),
            channelId: String(options?.channelId || 'alerts_v3'),
            sound: String(options?.sound || 'default'),
            body: JSON.stringify(data || {}),
            findmythingType: String(data?.type || ''),
            findmythingDirect: options?.silentDataOnly ? '0' : '1',
            url: String(data?.url || '/notifications'),
        };
        if (data?.conversationId) safeData.conversationId = String(data.conversationId);
        if (data?.callRequestId) safeData.callRequestId = String(data.callRequestId);
        if (data?.senderName) safeData.senderName = String(data.senderName);

        await getMessaging().send({
            token: fcmToken,
            data: safeData,
            android: {
                priority: 'high',
                ttl: data?.type === 'INCOMING_CALL' ? 45 * 1000 : data?.type === 'CALL_CANCELLED' ? 10 * 1000 : 2419200 * 1000,
                directBootOk: true,
            },
        });
        console.log(`[FCM] Direct push sent "${safeData.findmythingType || title}" to ${fcmToken.substring(0, 18)}...`);
        return true;
    } catch (err: any) {
        console.warn(`[FCM] Direct push failed (${err?.code || err?.message}), will fallback to Expo if available`);
        return false;
    }
}

// Helper function to send push notification via Expo with full response error checks
async function sendPushNotification(pushToken: string, title: string, body: string, data?: any, options?: PushOptions): Promise<boolean> {
    if (!isValidExpoPushToken(pushToken)) {
        console.warn(`[Push] Skipped invalid Expo push token: ${String(pushToken).substring(0, 25)}`);
        return false;
    }

    const message: any = {
        to: pushToken,
        title,
        body,
        data: data || {},
        priority: 'high',
        channelId: options?.channelId || 'default_v2',
        _displayInForeground: !options?.silentDataOnly,
    };
    if (!options?.silentDataOnly) {
        message.sound = options?.sound || 'default';
    }
    if (options?.categoryId) {
        message.categoryId = options.categoryId;
    }

    try {
        const res = await fetch('https://exp.host/--/api/v2/push/send', {
            method: 'POST',
            headers: {
                'Accept': 'application/json',
                'Accept-Encoding': 'gzip, deflate',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(message),
        });
        const json: any = await res.json().catch(() => null);
        const ticket = Array.isArray(json?.data) ? json.data[0] : json?.data;
        if (ticket?.status === 'error') {
            console.error(`[Push] Expo push error for ${pushToken.substring(0, 24)}...:`, ticket.message, ticket.details);
            return false;
        }
        console.log(`[Push] Sent "${title}" to ${pushToken.substring(0, 24)}... (id: ${ticket?.id || 'ok'})`);
        return true;
    } catch (error) {
        console.error('[Push] Network error sending push notification:', error);
        return false;
    }
}

// Send push notification across all registered app tokens of a user (direct native FCM preferred, Expo Push fallback)
async function sendPushToUser(user: any, title: string, body: string, data?: any, options?: PushOptions): Promise<void> {
    if (!user) return;
    const rawEntries: string[] = [];
    if (Array.isArray(user.pushTokens)) {
        for (const t of user.pushTokens) {
            if (typeof t === 'string' && t.trim()) rawEntries.push(t.trim());
        }
    }
    if (isValidExpoPushToken(user.pushToken)) {
        const alreadyCovered = rawEntries.some(e => e === user.pushToken || e.startsWith(`${user.pushToken}::fcm:`));
        if (!alreadyCovered) rawEntries.push(user.pushToken);
    }

    if (rawEntries.length === 0) return;

    const dedupedByDevice = new Map<string, { expoToken?: string; fcmToken?: string }>();
    for (const entry of rawEntries) {
        const parsed = splitStoredToken(entry);
        const key = parsed.fcmToken || parsed.expoToken;
        if (!key) continue;
        const prev = dedupedByDevice.get(parsed.expoToken || key) || {};
        dedupedByDevice.set(parsed.expoToken || key, {
            expoToken: parsed.expoToken || prev.expoToken,
            fcmToken: parsed.fcmToken || prev.fcmToken,
        });
    }

    await Promise.allSettled(
        Array.from(dedupedByDevice.values()).map(async ({ expoToken, fcmToken }) => {
            if (fcmToken) {
                const ok = await sendDirectFcmNotification(fcmToken, title, body, data, options);
                if (ok) return true;
            }
            if (expoToken && !options?.silentDataOnly) {
                return sendPushNotification(expoToken, title, body, data, options);
            }
            return false;
        })
    );
}

// Unified helper: persist DB notification, broadcast over WebSocket, and push over FCM/Expo
async function notifyUserAction(params: {
    userId: string;
    title: string;
    message: string;
    type: string;
    url: string;
    payload?: Record<string, any>;
    userObj?: any;
}): Promise<void> {
    const { userId, title, message, type, url, payload, userObj } = params;
    try {
        await prisma.notification.create({
            data: {
                userId,
                title,
                message,
                type,
                payload: JSON.stringify({ url, ...(payload || {}) }),
            },
        });
    } catch (e) {
        console.error('[Notify DB error]', e);
    }

    wsBroadcastToUser(userId, {
        type: 'NEW_NOTIFICATION',
        title,
        message,
        url,
        notificationType: type,
    });

    try {
        const target = userObj || (await prisma.user.findUnique({ where: { id: userId } }));
        if (target) {
            await sendPushToUser(target, title, message, { url, type, ...(payload || {}) });
        }
    } catch (e) {
        console.error('[Notify Push error]', e);
    }
}

function getGoogleMapsKey(): string {
    return (
        process.env.GOOGLE_MAPS_API_KEY ||
        process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY ||
        'AIzaSyBfBd_6W9AndpyPJW0gPsBUvlyiG21UWjc'
    );
}

// Middleware to authenticate token
const authenticateToken = (req: any, res: any, next: any) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.sendStatus(401);

    jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
        if (err) return res.sendStatus(403);
        req.user = user;
        next();
    });
};

// ============= In-Memory CAPTCHA Store =============
// Stores { text, expiresAt } keyed by captchaId
const captchaStore = new Map<string, { text: string; expiresAt: number }>();

// Clean up expired captchas every 10 minutes
setInterval(() => {
    const now = Date.now();
    for (const [id, captcha] of captchaStore.entries()) {
        if (captcha.expiresAt < now) captchaStore.delete(id);
    }
}, 10 * 60 * 1000);

// ============= Gemini AI Setup =============
const geminiClient = process.env.GEMINI_API_KEY
    ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
    : null;

// Try models in order of preference (newest/cheapest first)
const GEMINI_MODELS = [
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-1.5-flash',
];

const getGeminiModel = (modelIndex = 0, jsonMode = true) => {
    if (!geminiClient) throw new Error('GEMINI_API_KEY not configured');
    const modelName = GEMINI_MODELS[modelIndex] || GEMINI_MODELS[0];
    return geminiClient.getGenerativeModel({
        model: modelName,
        generationConfig: {
            responseMimeType: jsonMode ? "application/json" : "text/plain",
        },
        systemInstruction: jsonMode
            ? `You are the dedicated AI Agent for FindMyThing, a modern Lost & Found application.
Your primary goals are to:
1. Ensure all lost and found item reports are logically consistent, genuine, and high quality.
2. Strictly protect user privacy by blocking any attempts to share phone numbers, emails, or social media handles in public descriptions.
3. Prevent fraud by carefully analyzing the context of claims and security questions.
Always respond exactly in the requested JSON format without markdown formatting.`
            : `You are FindBot, a helpful, empathetic customer support assistant for the FindMyThing lost-and-found app.
Always reply in clean, friendly, plain conversational text using numbered steps or bullet points (•).
NEVER output JSON, curly braces, or code blocks.`
    });
};

// ============= AI Validation Endpoints =============

// Robust Gemini call — tries each model in fallback order
async function callGemini(prompt: string, jsonMode = true): Promise<string> {
    if (!geminiClient) throw new Error('GEMINI_API_KEY not configured');
    let lastErr: any;
    for (let i = 0; i < GEMINI_MODELS.length; i++) {
        try {
            const model = getGeminiModel(i, jsonMode);
            const result = await model.generateContent(prompt);
            return result.response.text().trim();
        } catch (err: any) {
            lastErr = err;
            const msg = (err.message || '').toLowerCase();
            // Retry on model-not-found, unsupported, or quota/rate-limit errors
            if (msg.includes('not found') || msg.includes('404') || msg.includes('not supported') || 
                msg.includes('429') || msg.includes('quota') || msg.includes('rate limit') || msg.includes('too many requests')) {
                console.warn(`Model ${GEMINI_MODELS[i]} failed (${msg}), trying next...`);
                continue;
            }
            throw err; // Other errors (like 401 Auth) — don't retry
        }
    }
    throw lastErr;
}

app.post('/api/ai/validate-complaint', async (req, res) => {
    const { name, category, description, location, date } = req.body;
    const prompt = `You are a lost item complaint validator for a mobile app.
Validate the following fields and return JSON only.
Today's Date: ${new Date().toISOString().split('T')[0]}

Fields submitted:
- Item Name: "${name || ''}"
- Category: "${category || ''}"
- Description: "${description || ''}"
- Location Lost: "${location || ''}"
- Date Lost: "${date || ''}"

Rules:
1. STRICT: The Category must logically match the Item Name. (e.g., iPhone must be Electronics. If Name is "Wallet" and Category is "Pets", set valid:false).
2. STRICT: The Location must be a realistic place. If it is gibberish or non-sensical, set valid:false.
3. STRICT: The Date Lost cannot be in the future. If it is after Today's Date, set valid:false.
4. Description must not contain phone numbers, emails, or social media handles.
5. If the report is otherwise genuine and makes sense, set valid:true.

Respond ONLY with this JSON:
{
  "valid": true or false,
  "issues": ["list of issues if any"],
  "suggestions": ["optional improvements"]
}`;
    try {
        let text = await callGemini(prompt);
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) text = jsonMatch[0];
        const parsed = JSON.parse(text);
        res.json(parsed);
    } catch (err: any) {
        console.error('AI validate-complaint error:', err.message);
        // On AI failure, don't block the submission
        res.json({ valid: true, issues: [], suggestions: [], error: err.message });
    }
});

// 1b. Validate founder report form fields
app.post('/api/ai/validate-founder-report', async (req, res) => {
    const { name, category, location, date, description, questions } = req.body;
    const qList = (questions || []).map((q: any, i: number) => `Q${i+1}: ${q.question} (Answer: ${q.answer})`).join('\n');
    const prompt = `You are a lost & found claim validator.
Check this founder report for logical consistency and security.
Today's Date: ${new Date().toISOString().split('T')[0]}

Fields:
- Name: "${name || ''}"
- Category: "${category || ''}"
- Location: "${location || ''}"
- Date: "${date || ''}"
- Description: "${description || ''}"
- Security Questions:
${qList}

Rules:
1. STRICT: The Category must logically match the Item Name. (e.g., If Name is "Wallet" and Category is "Pets", set valid:false).
2. STRICT: The Location must be a realistic place. If it is gibberish or non-sensical, set valid:false.
3. STRICT: The Date Found cannot be in the future. If it is after Today's Date, set valid:false.
4. Security questions must be highly relevant to the item.
5. STRICTLY BLOCK any phone numbers, emails, or social media links in the description or questions.
If all strict rules are passed and the report is realistic without contact info, set valid to true. Otherwise, set valid to false.

Respond ONLY with JSON:
{
  "valid": true/false,
  "reason": "explanation if invalid, empty string if valid",
  "issues": ["list of issues"],
  "detectedContactInfo": ["any detected contact info"]
}`;
    try {
        let text = await callGemini(prompt);
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) text = jsonMatch[0];
        res.json(JSON.parse(text));
    } catch (err: any) {
        console.error('AI validate-founder-report error:', err.message);
        res.json({ valid: true, reason: '', issues: [], detectedContactInfo: [] });
    }
});

// 2. Validate founder description (detect hidden phone numbers/contacts)
app.post('/api/ai/validate-description', async (req, res) => {
    const { description } = req.body;
    const prompt = `You are a content moderator for a lost & found app.
Check if the following description contains any contact information that should not be there.

Description: "${description || ''}"

Check for:
1. Phone numbers (any format: 9876543210, +91-98765-43210, 98765 43210, etc.)
2. Email addresses
3. WhatsApp numbers or links
4. Social media handles (@username, facebook.com/...)
5. Any other direct contact bypass attempts

Respond ONLY with this JSON (no markdown, no explanation):
{
  "valid": true/false,
  "reason": "explanation if invalid, empty string if valid",
  "detected": ["detected contact info if any"]
}`;
    try {
        let text = await callGemini(prompt);
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) text = jsonMatch[0];
        res.json(JSON.parse(text));
    } catch (err: any) {
        console.error('AI validate-description error:', err.message);
        res.json({ valid: true, reason: '', detected: [] });
    }
});

// 2b. Auto-generate description
app.post('/api/ai/generate-description', async (req, res) => {
    const { name, category, location, date, role } = req.body;
    const isVictim = role !== 'founder';
    const action = isVictim ? 'lost' : 'found';
    const firstWord = isVictim ? 'I lost my' : 'I found a';

    const prompt = `You are a user of a lost & found app writing a personal note.
Write exactly 2 sentences from a FIRST-PERSON perspective describing an item you ${action}.

CRITICAL RULES — you will be rejected if you break any:
1. The VERY FIRST words of the description MUST be: "${firstWord} ${name}"
   Example for victim: "I lost my ${name} at ${location}..."
   Example for founder: "I found a ${name} at ${location}..."
2. Write as the PERSON who ${action} the item — NOT as a support team or system.
3. Do NOT use phrases like "reported", "please contact", "FindMyThing", "contact support".
4. Do NOT include phone numbers, emails, or placeholder text.
5. Do NOT invent details beyond what is provided.
6. Keep it natural and personal, like a real person writing.

Item details:
- Name: ${name}
- Category: ${category}
- Location: ${location}
- Date: ${date}

Respond ONLY with this JSON (no markdown, no extra text):
{
  "description": "the 2-sentence personal description starting with '${firstWord} ${name}'"
}`;
    try {
        let text = await callGemini(prompt);
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) text = jsonMatch[0];
        const parsed = JSON.parse(text);
        let desc = parsed.description || '';
        // Enforce first-person start as a safety net
        if (desc && !desc.toLowerCase().startsWith('i ')) {
            desc = `${firstWord} ${name} at ${location} on ${date}. ${desc}`;
        }
        res.json({ description: desc });
    } catch (err: any) {
        console.error('AI generate-description error:', err.message);
        res.json({ description: '', error: err.message });
    }
});

// 3. Validate Q&A answers using mixed dynamic flow
app.post('/api/ai/validate-answers', async (req, res) => {
    const { questions, founderReportData } = req.body;
    if (!questions || !Array.isArray(questions) || questions.length === 0) {
        return res.status(400).json({ error: 'questions array required' });
    }
    
    // First, check for exact matches locally
    let allExact = true;
    for (const q of questions) {
        const u = q.userAnswer.toLowerCase().trim();
        const c = q.correctAnswer.toLowerCase().trim();
        if (u !== c) {
            allExact = false;
            break;
        }
    }
    
    if (allExact) {
        return res.json({ status: 'exact', message: 'Perfect match.' });
    }

    try {
        const qList = questions.map((q: any, i: number) =>
            `Q${i + 1}: "${q.question}"\n  Founder's Expected Answer: "${q.correctAnswer}"\n  Victim's Answer: "${q.userAnswer}"`
        ).join('\n\n');

        const prompt = `You are a lost item claim verifier.
Evaluate if the victim's answers logically prove they own the item, even if they aren't the exact words the founder used.

Founder's hidden report context:
Name: ${founderReportData?.name || ''}
Description: ${founderReportData?.description || ''}

Questions and answers:
${qList}

If the answers are completely wrong, respond with status "wrong".
If the answers are logically correct or very close (semantic match), respond with status "semantic" AND generate 2 follow-up questions. 
CRITICAL RULES FOR FOLLOW-UP QUESTIONS:
1. Do NOT ask questions where the answer is obvious from the Item's Name (e.g., if the name is "Physics Book Volume 1", do NOT ask "What is the subject?" or "What is the volume?").
2. Ask about HIDDEN details from the description (e.g., color, scratches, specific contents).
3. If the description is empty or lacks hidden details, ask questions only the true owner would know (e.g., "Are there any specific markings or names written on it?", "What specific brand or model is it?", "What was inside it?").
4. Make the questions challenging to prevent fraud.

Respond ONLY with this JSON:
{
  "status": "wrong" | "semantic",
  "followUpQuestions": ["Question 1?", "Question 2?"],
  "reason": "Brief explanation of your decision"
}`;

        let text = await callGemini(prompt);
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) text = jsonMatch[0];
        const parsed = JSON.parse(text);
        res.json(parsed);
    } catch (err: any) {
        console.error('AI validate-answers error:', err.message);
        res.json({ status: 'wrong', message: 'Validation failed.' });
    }
});

// ============= AI Support Assistant Endpoint =============

function getFallbackSupportResponse(query: string): string {
    const q = (query || '').toLowerCase();

    if (q.includes('wallet') || q.includes('purse') || q.includes('card') || q.includes('atm') || q.includes('credit') || q.includes('debit')) {
        return `🚨 Immediate Steps for Lost Wallet/Cards:
1. Block All Cards Immediately: Open your bank mobile apps or call customer care to block your debit/credit cards right now to prevent fraudulent transactions.
2. File a Lost Report (NCR): Visit your local police station or state police citizen portal to lodge a lost report for documents (PAN, Aadhaar, Driving License, Voter ID). This protects you from identity theft.
3. Post a Report on FindMyThing: Go to "Report Lost Item" -> Choose "Wallet / Purse". Mark the exact location and approximate time. Mention brand, color, but DO NOT publicly disclose full card numbers or sensitive credentials.
4. Keep Checking Notifications: If an honest finder spots it, our AI smart matching will alert you instantly.`;
    }

    if (q.includes('phone') || q.includes('mobile') || q.includes('iphone') || q.includes('android')) {
        return `🚨 Immediate Steps for Lost Mobile Phone:
1. Track / Mark as Lost:
   - Android: Visit google.com/android/find to locate, ring, secure, or erase the device.
   - iPhone: Visit icloud.com/find and mark the device as "Lost Mode".
2. Block SIM Card: Contact your telecom provider (Airtel/Jio/Vi/BSNL) to block your SIM so no one can intercept incoming OTPs or reset passwords.
3. Block IMEI on CEIR Portal: Visit ceir.gov.in to block your phone's IMEI across all Indian telecom networks so it cannot be reused.
4. Post on FindMyThing: Submit a Lost Report with model, color, and unique case details.
5. Watch out for scams: Never share your lock-screen passcode, Apple ID, or Google password with anyone claiming to have your phone.`;
    }

    if (q.includes('verify') || q.includes('ownership') || q.includes('proof') || q.includes('claim')) {
        return `🛡️ How to Verify Item Ownership:
1. Secret Verification Questions: When reporting a found item, keep private details hidden (e.g., serial number, wallpaper, contents inside pockets). Ask the claimant to describe these specific secret details.
2. Cross-Check Proof: Request a purchase invoice, serial number match, photo of the owner with the item, or ID verification.
3. Never release the item without mutual verification!
4. Use QR Handover: The owner must generate the handover QR code from within FindMyThing, and the founder scans it to confirm the exchange.`;
    }

    if (q.includes('qr') || q.includes('handover') || q.includes('return')) {
        return `🤝 How the Secure QR Handover Works:
1. Once both parties agree to meet after verification, the Owner opens the claim in FindMyThing and taps "Generate Handover QR Code".
2. The Finder taps "Scan Handover QR Code" using the in-app scanner.
3. Once scanned, the system registers the secure digital handshake, immediately updating the status to "Resolved" and releasing any pledged reward acknowledgment.
4. Always conduct the handover in a well-lit, public location (such as a metro station, coffee shop, or police station).`;
    }

    if (q.includes('call') || q.includes('audio') || q.includes('mic') || q.includes('hear')) {
        return `📞 Troubleshooting In-App Audio Calls:
1. Microphone Permission: Make sure your browser or phone has granted microphone permission to FindMyThing.
2. Audio Controls: You can toggle Mute and Speaker directly from the call screen or ringing screen.
3. Network Stability: WebRTC voice calls require an active internet connection (Wi-Fi or 4G/5G).
4. If Call Fails to Connect: Try hanging up and calling again, or send a direct in-app message in the chat screen to coordinate.`;
    }

    if (q.includes('money') || q.includes('ransom') || q.includes('charge') || q.includes('fee') || q.includes('pay') || q.includes('scam') || q.includes('fraud')) {
        return `⚠️ CRITICAL SAFETY ALERT — Beware of Scams:
1. DO NOT SEND ADVANCE MONEY: Never pay any upfront courier charges, delivery fees, or "reward deposits" before seeing and verifying your item in person.
2. Legitimate finders will gladly meet in a public location or hand the item over to a local police station or lost-and-found desk.
3. If anyone threatens you or demands unreasonable payments, block them and report the user immediately via FindMyThing support or your local police.`;
    }

    if (q.includes('message') || q.includes('chat') || q.includes('tick')) {
        return `💬 In-App Chat Status Guide:
- Single Tick (✓): Message sent from your device to the server.
- Double Grey Ticks (✓✓): Message successfully delivered to the recipient's phone.
- Double Blue Ticks (✓✓): Recipient has opened and read your message.
- If the other person is not replying, their phone might be offline or silent. Check back in a little while or try the in-app audio call button.`;
    }

    if (q.includes('safe') || q.includes('meet') || q.includes('location')) {
        return `💡 Safe Handover Guidelines:
1. Meet in Broad Daylight: Choose busy, well-lit public spots such as metro/train stations, shopping malls, university desks, or near police stations.
2. Never Meet in Secluded Areas: Never meet alone at late night or invite strangers to private residences.
3. Bring a Friend: Whenever possible, bring a friend or family member along for the handover.
4. Verify First, Return Second: Complete the digital QR verification handshake on the spot.`;
    }

    return `👋 I am FindBot, your FindMyThing assistant!
Here is how I can assist you:
- Report a Lost Item: Tap "Report Lost Item" on the home screen to submit item details and location.
- Report a Found Item: Tap "Report Found Item" to upload photos and assist the owner.
- AI Smart Matching: Our AI automatically pairs lost reports with found reports and notifies you.
- Safe Communication: Chat or call anonymously inside the app without revealing your personal phone number.
- Need urgent advice? Ask me about: "Lost wallet", "Lost phone", "How to verify ownership", "Secure QR handover", or "Safety tips".`;
}

function formatPlainSupportReply(raw: string): string {
    const trimmed = (raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    if (trimmed.startsWith('{')) {
        try {
            const parsed: any = JSON.parse(trimmed);
            const parts: string[] = [];
            const root = parsed.response || parsed;
            const mainText = root.text || root.message || root.reply || root.answer;
            if (typeof mainText === 'string' && mainText.trim()) parts.push(mainText.trim());
            const items = root.actions || root.steps || root.bullets || [];
            if (Array.isArray(items)) {
                for (const item of items) {
                    if (typeof item === 'string' && item.trim()) parts.push(`• ${item.trim()}`);
                    else if (item && typeof item === 'object' && (item.text || item.label || item.description)) {
                        parts.push(`• ${String(item.text || item.label || item.description).trim()}`);
                    }
                }
            }
            if (parts.length > 0) return parts.join('\n\n');
        } catch {}
    }
    return trimmed;
}

app.post('/api/ai/support-assistant', async (req, res) => {
    try {
        const { message, history } = req.body;
        if (!message || typeof message !== 'string') {
            return res.status(400).json({ error: 'Message is required' });
        }

        const prompt = `You are "FindBot", the official AI Support & Safety Assistant for "FindMyThing", an AI-powered lost and found recovery network.
Your mission is to provide clear, reassuring, empathetic, and actionable guidance to users.

CONTEXT ABOUT FINDMYTHING:
- Core Capabilities:
  1. "Report Lost Item" (Victim): Submit category, title, description, location, photos, optional reward, and secret verification questions.
  2. "Report Found Item" (Founder): Honest finders report discovered items with location and photos. Sensitive details (serial numbers, cash amount, inside marks) are kept hidden as proof challenges.
  3. "Smart AI Matching": Automatically matches lost complaints with found reports using AI semantic comparison and geo-proximity, sending instant push notifications.
  4. "In-App Chat & Voice Calls": Real-time chat with delivery receipts (Single tick = Sent, Double tick = Delivered, Blue = Read). Anonymous WebRTC voice calls without revealing phone numbers, with mute and speaker toggles.
  5. "Ownership Verification": Claimant answers secret questions or provides proof (receipt, unique mark, photo) before handover.
  6. "Secure QR Handover": Owner generates claim QR code in the app; founder scans it upon meeting to digitally confirm item return and resolve the claim.
  7. "Communities & Local Alerts": College campuses, offices, residential areas with localized lost-and-found boards.

INSTRUCTION RULES:
- If user asks about lost wallet/cards/phone/IDs: Give urgent, prioritized security actions first (blocking cards/SIM/CEIR, filing police NCR report) before app reporting steps.
- If user mentions ransom, upfront payment, courier fees, or scams: Warn them strongly NEVER to pay advance money or share OTPs/passwords.
- If user has technical issues (calls, notifications, QR scan, chat ticks): Explain the exact technical remedy clearly.
- Keep responses friendly, structured with bullet points, concise, and focused on resolution.

User Question: "${message}"
${history && history.length ? 'Recent Context:\n' + JSON.stringify(history.slice(-4)) : ''}

Respond directly:`;

        let reply;
        try {
            reply = await callGemini(prompt, false);
            reply = formatPlainSupportReply(reply);
        } catch (aiErr: any) {
            console.warn('Gemini support bot call failed, falling back to rule-based assistant:', aiErr.message);
            reply = getFallbackSupportResponse(message);
        }

        res.json({ reply });
    } catch (err) {
        console.error('Support assistant error:', err);
        res.json({ reply: getFallbackSupportResponse(req.body?.message || '') });
    }
});

// ============= CAPTCHA Endpoints =============

// Generate CAPTCHA
app.get('/api/captcha/generate', (req, res) => {
    // Generate two random numbers for a math problem
    const a = Math.floor(Math.random() * 9) + 1;
    const b = Math.floor(Math.random() * 9) + 1;
    const answer = String(a + b);
    const question = `${a} + ${b} = ?`;

    const captchaId = uuidv4();
    // Store the answer server-side, expire in 5 minutes
    captchaStore.set(captchaId, { text: answer, expiresAt: Date.now() + 5 * 60 * 1000 });
    // Return the question as plain text — frontend renders it (no SVG/image, avoids Fabric incompatibility)
    res.json({ captchaId, question });
});

// Verify CAPTCHA
app.post('/api/captcha/verify', (req, res) => {
    const { captchaId, answer } = req.body;
    const stored = captchaStore.get(captchaId);
    if (!stored) return res.status(400).json({ valid: false, error: 'CAPTCHA expired or not found. Please refresh.' });
    if (Date.now() > stored.expiresAt) {
        captchaStore.delete(captchaId);
        return res.status(400).json({ valid: false, error: 'CAPTCHA expired. Please refresh.' });
    }
    const isValid = String(answer).trim() === String(stored.text).trim();
    if (isValid) captchaStore.delete(captchaId); // Single-use
    res.json({ valid: isValid });
});

// ============= Auth Endpoints =============

// Phone Login (Primary Authentication)
app.post('/api/auth/phone-login', async (req, res) => {
    try {
        const { firebaseIdToken, name, pushToken, latitude, longitude, location } = req.body;

        if (!firebaseIdToken) {
            return res.status(400).json({ error: 'Firebase ID Token is required' });
        }

        // Verify the token with Firebase Admin
        const decodedToken = await getAuth().verifyIdToken(firebaseIdToken);
        const phone = decodedToken.phone_number;

        if (!phone) {
            return res.status(400).json({ error: 'Phone number not found in token' });
        }

        let user = await prisma.user.findUnique({ where: { phone } });

        if (!user) {
            if (!name) {
                // If user doesn't exist, name must be provided (from Onboarding screen)
                return res.status(400).json({ error: 'User does not exist. Name is required to register.' });
            }
            
            user = await prisma.user.create({
                data: {
                    phone,
                    name,
                    location,
                    latitude,
                    longitude,
                    pushToken,
                    password: ''
                },
            });
        } else {
            // User exists, update location/push token only with valid non-null values (never overwrite valid pushToken with null)
            try {
                const updateData: any = {};
                if (location) updateData.location = location;
                if (typeof latitude === 'number' && typeof longitude === 'number') {
                    updateData.latitude = latitude;
                    updateData.longitude = longitude;
                }
                if (isValidExpoPushToken(pushToken)) {
                    updateData.pushToken = pushToken;
                    const merged = Array.from(new Set([pushToken, ...(user.pushTokens || [])])).slice(0, 5);
                    updateData.pushTokens = merged;
                }
                if (Object.keys(updateData).length > 0) {
                    await prisma.user.update({
                        where: { id: user.id },
                        data: updateData
                    });
                }
            } catch (ignore) {
                console.warn('Could not update user location/push token on login:', ignore);
            }
        }

        const token = jwt.sign({ id: user.id, phone: user.phone }, JWT_SECRET);
        res.json({ token, user: { id: user.id, name: user.name, phone: user.phone } });
    } catch (error) {
        console.error('Phone auth error:', error);
        res.status(500).json({
            error: 'Phone auth failed',
            details: error instanceof Error ? error.message : String(error)
        });
    }
});

// Update Push Token and/or Location (supports updating location on Web without a pushToken)
app.post('/api/auth/update-push-token', authenticateToken, async (req: any, res: any) => {
    try {
        const { pushToken, devicePushToken, latitude, longitude } = req.body;
        const userId = req.user.id;
        const hasValidExpo = isValidExpoPushToken(pushToken);
        const cleanDeviceToken = typeof devicePushToken === 'string' && devicePushToken.trim().length > 10 ? devicePushToken.trim() : '';
        const hasCoords = typeof latitude === 'number' && typeof longitude === 'number';

        if (!hasValidExpo && !cleanDeviceToken && !hasCoords) {
            return res.status(400).json({ error: 'Valid pushToken, devicePushToken, or latitude/longitude coordinates required' });
        }

        const existingUser = await prisma.user.findUnique({ where: { id: userId } });
        const updateData: any = {};
        if (hasValidExpo || cleanDeviceToken) {
            if (hasValidExpo) {
                updateData.pushToken = pushToken;
            }
            const combinedEntry = hasValidExpo && cleanDeviceToken
                ? `${pushToken}::fcm:${cleanDeviceToken}`
                : hasValidExpo
                    ? pushToken
                    : `fcm:${cleanDeviceToken}`;

            const existingList: string[] = Array.isArray(existingUser?.pushTokens) ? existingUser.pushTokens : [];
            const filtered = existingList.filter((entry: string) => {
                if (hasValidExpo && (entry === pushToken || entry.startsWith(`${pushToken}::fcm:`))) return false;
                if (cleanDeviceToken && (entry === `fcm:${cleanDeviceToken}` || entry.endsWith(`::fcm:${cleanDeviceToken}`))) return false;
                return true;
            });
            updateData.pushTokens = [combinedEntry, ...filtered].slice(0, 5);
        }
        if (hasCoords) {
            updateData.latitude = latitude;
            updateData.longitude = longitude;
        }

        await prisma.user.update({
            where: { id: userId },
            data: updateData,
        });
        res.json({ message: 'Push token and location updated successfully' });
    } catch (error) {
        console.error('Error updating push token:', error);
        res.status(500).json({ error: 'Failed to update push token' });
    }
});

// Delete user account cleanly
app.delete('/api/auth/account', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        await prisma.notification.deleteMany({ where: { userId } });
        await prisma.message.deleteMany({ where: { senderId: userId } });
        await prisma.callRequest.deleteMany({ where: { OR: [{ initiatorId: userId }, { recipientId: userId }] } });
        await prisma.communityMember.deleteMany({ where: { userId } });
        await prisma.organizationAdmin.deleteMany({ where: { userId } });
        await prisma.complaint.deleteMany({ where: { userId } });
        const userItems = await prisma.item.findMany({ where: { userId }, select: { id: true } });
        const itemIds = userItems.map(i => i.id);
        if (itemIds.length > 0) {
            await prisma.question.deleteMany({ where: { itemId: { in: itemIds } } });
            await prisma.item.deleteMany({ where: { id: { in: itemIds } } });
        }
        await prisma.user.delete({ where: { id: userId } });
        res.json({ success: true });
    } catch (error) {
        console.error('Error deleting account:', error);
        res.status(500).json({ error: 'Failed to delete account' });
    }
});

// ============= Google Maps & Places Proxy Endpoints (with OSM/Overpass Fallback) =============

app.get('/api/places/autocomplete', async (req, res) => {
    const input = String(req.query.input || '').trim();
    const lat = req.query.lat ? parseFloat(String(req.query.lat)) : undefined;
    const lng = req.query.lng ? parseFloat(String(req.query.lng)) : undefined;
    if (input.length < 2) return res.json({ results: [] });

    const key = getGoogleMapsKey();
    try {
        let gUrl = `https://maps.googleapis.com/maps/api/place/autocomplete/json?input=${encodeURIComponent(input)}&key=${encodeURIComponent(key)}`;
        if (lat !== undefined && lng !== undefined && !isNaN(lat) && !isNaN(lng)) {
            gUrl += `&location=${lat},${lng}&radius=50000`;
        }
        const gRes = await fetch(gUrl);
        if (gRes.ok) {
            const gData: any = await gRes.json();
            if (gData.status === 'OK' && Array.isArray(gData.predictions)) {
                const results = gData.predictions.map((p: any) => ({
                    place_id: p.place_id,
                    googlePlaceId: p.place_id,
                    display_name: p.description,
                    main_text: p.structured_formatting?.main_text || p.description,
                    secondary_text: p.structured_formatting?.secondary_text || '',
                    source: 'google',
                }));
                return res.json({ results, provider: 'google' });
            }
            if (gData.status === 'ZERO_RESULTS') {
                return res.json({ results: [], provider: 'google' });
            }
            console.warn('[Places Autocomplete] Google status:', gData.status, gData.error_message || '');
        }
    } catch (err: any) {
        console.warn('[Places Autocomplete] Google error:', err.message);
    }

    // Fallback to Photon + Nominatim
    const combined: any[] = [];
    try {
        let photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(input)}&limit=10`;
        if (lat !== undefined && lng !== undefined) photonUrl += `&lat=${lat}&lon=${lng}`;
        const pRes = await fetch(photonUrl, { headers: { 'User-Agent': 'FindMyThingApp/1.0' } });
        if (pRes.ok) {
            const pData: any = await pRes.json();
            for (const f of (pData.features || [])) {
                const p = f.properties || {};
                const c = f.geometry?.coordinates || [0, 0];
                const name = p.name || p.street || input;
                const display = [name, p.city || p.district || p.state].filter(Boolean).join(', ');
                combined.push({
                    place_id: `photon-${c[1]}-${c[0]}`,
                    display_name: display,
                    lat: String(c[1]),
                    lon: String(c[0]),
                    distanceKm: (lat !== undefined && lng !== undefined) ? calculateDistance(lat, lng, c[1], c[0]) : undefined,
                    source: 'osm',
                });
            }
        }
    } catch {}
    try {
        let nomUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(input)}&format=json&limit=8`;
        if (lat !== undefined && lng !== undefined) {
            const delta = 0.5;
            nomUrl += `&viewbox=${lng - delta},${lat + delta},${lng + delta},${lat - delta}`;
        }
        const nRes = await fetch(nomUrl, { headers: { 'User-Agent': 'FindMyThingApp/1.0' } });
        if (nRes.ok) {
            const nData: any = await nRes.json();
            if (Array.isArray(nData)) {
                for (const item of nData) {
                    const itemLat = parseFloat(item.lat);
                    const itemLon = parseFloat(item.lon);
                    combined.push({
                        place_id: String(item.place_id),
                        display_name: item.display_name,
                        lat: item.lat,
                        lon: item.lon,
                        distanceKm: (lat !== undefined && lng !== undefined) ? calculateDistance(lat, lng, itemLat, itemLon) : undefined,
                        source: 'osm',
                    });
                }
            }
        }
    } catch {}
    res.json({ results: combined, provider: 'osm' });
});

app.get('/api/places/details', async (req, res) => {
    const placeId = String(req.query.placeId || '').trim();
    if (!placeId) return res.status(400).json({ error: 'placeId required' });

    const key = getGoogleMapsKey();
    try {
        const url = `https://maps.googleapis.com/maps/api/place/details/json?place_id=${encodeURIComponent(placeId)}&fields=name,formatted_address,geometry&key=${encodeURIComponent(key)}`;
        const gRes = await fetch(url);
        if (gRes.ok) {
            const gData: any = await gRes.json();
            if (gData.status === 'OK' && gData.result?.geometry?.location) {
                const r = gData.result;
                return res.json({
                    name: r.name,
                    display_name: r.name && !r.formatted_address?.startsWith(r.name)
                        ? `${r.name}, ${r.formatted_address}`
                        : (r.formatted_address || r.name),
                    lat: r.geometry.location.lat,
                    lon: r.geometry.location.lng,
                });
            }
        }
    } catch {}
    res.status(404).json({ error: 'Place details unavailable' });
});

app.get('/api/places/nearby', async (req, res) => {
    const lat = parseFloat(String(req.query.lat || ''));
    const lng = parseFloat(String(req.query.lng || ''));
    if (isNaN(lat) || isNaN(lng)) return res.json({ results: [] });

    const key = getGoogleMapsKey();
    try {
        const url = `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${lat},${lng}&rankby=distance&key=${encodeURIComponent(key)}`;
        const gRes = await fetch(url);
        if (gRes.ok) {
            const gData: any = await gRes.json();
            if (gData.status === 'OK' && Array.isArray(gData.results)) {
                const results = gData.results.slice(0, 15).map((p: any) => {
                    const pLat = p.geometry?.location?.lat;
                    const pLon = p.geometry?.location?.lng;
                    const display = [p.name, p.vicinity].filter(Boolean).join(', ');
                    return {
                        place_id: p.place_id,
                        display_name: display,
                        lat: String(pLat),
                        lon: String(pLon),
                        distanceKm: (pLat && pLon) ? calculateDistance(lat, lng, pLat, pLon) : 0,
                        source: 'google',
                    };
                });
                return res.json({ results, provider: 'google' });
            }
        }
    } catch {}

    // Fallback: OpenStreetMap Overpass API nearby named POIs within 1.5 km
    try {
        const overpassQuery = `[out:json][timeout:6];(node(around:1500,${lat},${lng})[name];way(around:1500,${lat},${lng})[name]["amenity"];way(around:1500,${lat},${lng})[name]["shop"];way(around:1500,${lat},${lng})[name]["building"];);out center 20;`;
        const ovRes = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `data=${encodeURIComponent(overpassQuery)}`,
        });
        if (ovRes.ok) {
            const ovData: any = await ovRes.json();
            const pois = (ovData.elements || [])
                .map((el: any) => {
                    const elLat = el.lat || el.center?.lat;
                    const elLon = el.lon || el.center?.lon;
                    const name = el.tags?.name;
                    if (!elLat || !elLon || !name) return null;
                    const extra = el.tags?.['addr:street'] || el.tags?.['addr:suburb'] || el.tags?.amenity || el.tags?.shop || '';
                    return {
                        place_id: `ov-${el.id}`,
                        display_name: extra ? `${name}, ${extra}` : name,
                        lat: String(elLat),
                        lon: String(elLon),
                        distanceKm: calculateDistance(lat, lng, elLat, elLon),
                        source: 'overpass',
                    };
                })
                .filter(Boolean)
                .sort((a: any, b: any) => a.distanceKm - b.distanceKm)
                .slice(0, 15);
            return res.json({ results: pois, provider: 'overpass' });
        }
    } catch {}

    res.json({ results: [] });
});

async function fetchOverpassNearestLandmark(lat: number, lng: number): Promise<{ name: string; vicinity: string; distanceKm: number } | null> {
    try {
        const overpassQuery = `[out:json][timeout:6];(node(around:2000,${lat},${lng})[name];way(around:2000,${lat},${lng})[name]["amenity"];way(around:2000,${lat},${lng})[name]["shop"];way(around:2000,${lat},${lng})[name]["building"];);out center 20;`;
        const ovRes = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `data=${encodeURIComponent(overpassQuery)}`,
        });
        if (!ovRes.ok) return null;
        const ovData: any = await ovRes.json();
        const pois = (ovData.elements || [])
            .map((el: any) => {
                const elLat = el.lat || el.center?.lat;
                const elLon = el.lon || el.center?.lon;
                const name = el.tags?.name;
                if (!elLat || !elLon || !name) return null;
                const vicinity = [el.tags?.['addr:street'], el.tags?.['addr:suburb'] || el.tags?.['addr:city']].filter(Boolean).join(', ');
                return {
                    name: String(name),
                    vicinity,
                    distanceKm: calculateDistance(lat, lng, elLat, elLon),
                };
            })
            .filter(Boolean)
            .sort((a: any, b: any) => a.distanceKm - b.distanceKm);
        return pois[0] || null;
    } catch {
        return null;
    }
}

app.get('/api/places/geocode', async (req, res) => {
    const lat = parseFloat(String(req.query.lat || ''));
    const lng = parseFloat(String(req.query.lng || ''));
    if (isNaN(lat) || isNaN(lng)) return res.status(400).json({ error: 'lat and lng required' });

    const key = getGoogleMapsKey();
    let landmark = '';
    let landmarkVicinity = '';
    try {
        const [geoRes, nearbyRes] = await Promise.all([
            fetch(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${encodeURIComponent(key)}`),
            fetch(`https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${lat},${lng}&rankby=distance&key=${encodeURIComponent(key)}`)
        ]);
        if (nearbyRes.ok) {
            const nData: any = await nearbyRes.json();
            if (nData.status === 'OK' && nData.results?.length > 0) {
                const top = nData.results[0];
                const dKm = calculateDistance(lat, lng, top.geometry.location.lat, top.geometry.location.lng);
                if (top.name && dKm <= 2.0) {
                    landmark = dKm <= 0.15 ? top.name : `Nearby ${top.name}`;
                    landmarkVicinity = top.vicinity || '';
                }
            }
        }
        if (geoRes.ok) {
            const gData: any = await geoRes.json();
            if (gData.status === 'OK' && gData.results?.length > 0) {
                const preferredTypes = ['street_address', 'premise', 'subpremise', 'route', 'neighborhood', 'sublocality_level_2', 'sublocality_level_1'];
                const bestResult =
                    preferredTypes.map(t => gData.results.find((r: any) => r.types?.includes(t))).find(Boolean) ||
                    gData.results.find((r: any) => !r.types?.includes('plus_code')) ||
                    gData.results[0];
                let formatted = (bestResult.formatted_address || '').replace(/^[A-Z0-9]{4,8}\+[A-Z0-9]{2,4},?\s*/i, '').trim();
                const comps: any[] = bestResult.address_components || [];
                const fineLocal = comps.find((c: any) =>
                    c.types?.includes('neighborhood') || c.types?.includes('sublocality_level_2') || c.types?.includes('sublocality_level_3')
                )?.long_name;
                if (fineLocal && !formatted.toLowerCase().includes(fineLocal.toLowerCase())) {
                    formatted = `${fineLocal}, ${formatted}`;
                }
                const rawLandmarkName = landmark.replace(/^Nearby\s+/i, '');
                // If nearby landmark has a specific street/locality vicinity, prefer it when geocode formatted_address disagrees
                if (landmark && landmarkVicinity) {
                    const vicinityArea = landmarkVicinity.split(',').map((s: string) => s.trim()).filter(Boolean).slice(-2)[0];
                    if (vicinityArea && !formatted.toLowerCase().includes(vicinityArea.toLowerCase())) {
                        const cityComp = comps.find((c: any) => c.types?.includes('locality'))?.long_name;
                        const postalComp = comps.find((c: any) => c.types?.includes('postal_code'))?.long_name;
                        const tail = [cityComp, postalComp].filter(p => p && !landmarkVicinity.toLowerCase().includes(p.toLowerCase()));
                        const combined = [landmark, landmarkVicinity, ...tail].filter(Boolean).join(', ');
                        return res.json({ address: combined, provider: 'google' });
                    }
                }
                const address = landmark && (!rawLandmarkName || !formatted.toLowerCase().includes(rawLandmarkName.toLowerCase()))
                    ? `${landmark}, ${formatted}`
                    : formatted;
                return res.json({ address, provider: 'google' });
            }
        }
        if (landmark) {
            const addr = landmarkVicinity ? `${landmark}, ${landmarkVicinity}` : landmark;
            return res.json({ address: addr, provider: 'google-nearby' });
        }
    } catch {}

    // Fallback to OpenStreetMap Nominatim zoom=18 + Overpass nearest landmark
    try {
        const [nomRes, ovLandmark] = await Promise.all([
            fetch(
                `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=18&addressdetails=1`,
                { headers: { 'User-Agent': 'FindMyThingApp/1.0', 'Accept-Language': 'en-US,en;q=0.9' } }
            ).catch(() => null),
            fetchOverpassNearestLandmark(lat, lng),
        ]);
        const ovLabel = ovLandmark
            ? (ovLandmark.distanceKm <= 0.15 ? ovLandmark.name : `Nearby ${ovLandmark.name}`)
            : '';

        if (nomRes && nomRes.ok) {
            const data: any = await nomRes.json();
            if (data?.address) {
                const a = data.address;
                const directPoi = data.name || a.amenity || a.building || a.shop || a.place;
                const parts = [
                    directPoi || ovLabel,
                    a.road || a.street,
                    a.neighbourhood || a.quarter || a.residential,
                    a.suburb || a.village,
                    a.city_district,
                    a.town || a.city || a.county,
                    a.postcode
                ].filter(Boolean);
                const uniq: string[] = [];
                for (const p of parts) {
                    if (!uniq.some(u => u.toLowerCase() === String(p).toLowerCase())) uniq.push(p);
                }
                if (uniq.length >= 2) return res.json({ address: uniq.join(', '), provider: 'osm' });
                if (data.display_name) {
                    const addr = !directPoi && ovLabel ? `${ovLabel}, ${data.display_name}` : data.display_name;
                    return res.json({ address: addr, provider: 'osm' });
                }
            }
        }

        if (ovLandmark) {
            const addr = ovLandmark.vicinity ? `${ovLabel}, ${ovLandmark.vicinity}` : ovLabel;
            return res.json({ address: addr, provider: 'overpass' });
        }
    } catch {}
    res.json({ address: `Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`, provider: 'coords' });
});

// ============= Call State Recovery Endpoints (for Background / Closed App Notification Answering) =============

app.get('/api/calls/pending', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const cutoff = new Date(Date.now() - 75 * 1000); // Active ringing calls within 75s
        const call = await prisma.callRequest.findFirst({
            where: {
                recipientId: userId,
                status: 'PENDING',
                createdAt: { gte: cutoff },
            },
            orderBy: { createdAt: 'desc' },
            include: { initiator: { select: { id: true, name: true } } },
        });
        if (!call) return res.json({ call: null });

        let parsedSdp = null;
        try { parsedSdp = call.sdp ? JSON.parse(call.sdp) : null; } catch {}
        const iceCandidates = pendingCallIceMap.get(call.conversationId) || [];

        res.json({
            call: {
                callRequestId: call.id,
                conversationId: call.conversationId,
                senderId: call.initiatorId,
                senderName: call.initiator?.name || 'Unknown',
                sdp: parsedSdp,
                iceCandidates,
                createdAt: call.createdAt,
            }
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/calls/conversation/:conversationId/pending', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { conversationId } = req.params;
        const requestedCallId = req.query?.callRequestId ? String(req.query.callRequestId) : null;
        const cutoff = new Date(Date.now() - 120 * 1000);

        let call = await prisma.callRequest.findFirst({
            where: {
                conversationId,
                recipientId: userId,
                status: 'PENDING',
                createdAt: { gte: cutoff },
            },
            orderBy: { createdAt: 'desc' },
            include: { initiator: { select: { id: true, name: true } } },
        });

        let alreadyAccepted = false;
        if (!call && requestedCallId) {
            call = await prisma.callRequest.findFirst({
                where: {
                    id: requestedCallId,
                    conversationId,
                    recipientId: userId,
                    status: { in: ['PENDING', 'ACCEPTED'] },
                    createdAt: { gte: cutoff },
                },
                include: { initiator: { select: { id: true, name: true } } },
            });
            alreadyAccepted = Boolean(call && call.status === 'ACCEPTED');
        }

        if (!call) return res.json({ call: null });

        let parsedSdp = null;
        try { parsedSdp = call.sdp ? JSON.parse(call.sdp) : null; } catch {}
        const iceCandidates = pendingCallIceMap.get(conversationId) || [];

        res.json({
            alreadyAccepted,
            call: {
                callRequestId: call.id,
                conversationId: call.conversationId,
                senderId: call.initiatorId,
                senderName: call.initiator?.name || 'Unknown',
                status: call.status,
                sdp: parsedSdp,
                iceCandidates,
            }
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/calls/:id/accept', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const { sdp } = req.body || {};
        const call = await prisma.callRequest.findUnique({ where: { id } });
        if (!call) return res.status(404).json({ error: 'Call not found' });
        if (call.recipientId !== req.user.id) return res.status(403).json({ error: 'Forbidden' });
        if (call.status === 'ENDED' || call.status === 'REJECTED') {
            return res.json({ success: false, status: call.status });
        }
        if (call.status === 'PENDING') {
            await prisma.callRequest.update({
                where: { id },
                data: { status: 'ACCEPTED' },
            });
        }
        if (sdp) {
            wsBroadcastToUser(call.initiatorId, {
                type: 'CALL_ANSWER',
                conversationId: call.conversationId,
                sdp,
                senderId: req.user.id,
            });
        }
        res.json({ success: true, status: 'ACCEPTED' });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/calls/:id/reject', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const call = await prisma.callRequest.findUnique({ where: { id } });
        if (!call) return res.status(404).json({ error: 'Call not found' });
        await prisma.callRequest.update({
            where: { id },
            data: { status: 'REJECTED', endedAt: new Date() }
        });
        pendingCallIceMap.delete(call.conversationId);
        wsBroadcastToUser(call.initiatorId, { type: 'CALL_REJECTED', conversationId: call.conversationId });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/calls/:id/end', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const call = await prisma.callRequest.findUnique({ where: { id } });
        if (!call) return res.status(404).json({ error: 'Call not found' });
        await prisma.callRequest.update({
            where: { id },
            data: { status: 'ENDED', endedAt: new Date() }
        });
        pendingCallIceMap.delete(call.conversationId);
        const peerId = call.initiatorId === req.user.id ? call.recipientId : call.initiatorId;
        wsBroadcastToUser(peerId, { type: 'CALL_ENDED', conversationId: call.conversationId });
        try {
            const peerUser = await prisma.user.findUnique({ where: { id: peerId } });
            if (peerUser) {
                await sendPushToUser(peerUser, 'Call ended', 'Call ended', {
                    type: 'CALL_CANCELLED',
                    conversationId: call.conversationId,
                    callRequestId: id,
                }, { silentDataOnly: true });
            }
        } catch {}
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

function buildLeadFromNotification(notif: any, payload: any, foundItem: any) {
    return {
        notificationId: notif.id,
        itemId: foundItem.id,
        complaintId: payload?.complaintId || null,
        verified: Boolean(payload?.verified),
        callFeedback: payload?.callFeedback || null,
        callFeedbackAt: payload?.callFeedbackAt || null,
        item: {
            id: foundItem.id,
            name: foundItem.name,
            category: foundItem.category,
            location: foundItem.location,
            date: foundItem.date,
            description: foundItem.description,
            contactInfo: foundItem.contactInfo,
            status: foundItem.status,
            userId: foundItem.userId,
            founderName: foundItem.user?.name || 'Founder',
        },
    };
}

app.get('/api/auth/me', authenticateToken, async (req: any, res) => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: req.user.id },
            include: {
                items: {
                    orderBy: { createdAt: 'desc' },
                    include: { questions: true }
                },
                complaints: { orderBy: { createdAt: 'desc' } },
                notifications: { orderBy: { createdAt: 'desc' } },
            },
        });
        if (!user) return res.status(404).json({ error: 'User not found' });

        // Build per-complaint Leads from MATCH_ALERT / CLAIM_REQUEST notifications
        const leadNotifs: Array<{ notif: any; payload: any }> = [];
        const itemIds = new Set<string>();
        for (const n of user.notifications || []) {
            if ((n.type === 'MATCH_ALERT' || n.type === 'CLAIM_REQUEST') && n.payload) {
                try {
                    const p = JSON.parse(n.payload);
                    if (p?.complaintId && p?.itemId) {
                        leadNotifs.push({ notif: n, payload: p });
                        itemIds.add(String(p.itemId));
                    }
                } catch {}
            }
        }

        const leadItems = itemIds.size > 0
            ? await prisma.item.findMany({
                where: { id: { in: Array.from(itemIds) } },
                include: { user: { select: { id: true, name: true } } },
            })
            : [];
        const itemMap = new Map<string, any>(leadItems.map((it: any) => [it.id, it]));

        const enrichedComplaints = (user.complaints || []).map((c: any) => {
            const seenItems = new Set<string>();
            const leads: any[] = [];
            for (const { notif, payload } of leadNotifs) {
                if (payload.complaintId !== c.id) continue;
                const itemIdStr = String(payload.itemId);
                if (seenItems.has(itemIdStr)) continue;
                seenItems.add(itemIdStr);
                const foundItem = itemMap.get(itemIdStr);
                if (!foundItem) continue;
                leads.push(buildLeadFromNotification(notif, payload, foundItem));
            }
            return { ...c, leads };
        });

        res.json({ ...user, complaints: enrichedComplaints });
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch profile' });
    }
});

// ============= Notification Endpoints =============

app.get('/api/notifications', authenticateToken, async (req: any, res) => {
    try {
        const notifications = await prisma.notification.findMany({
            where: { userId: req.user.id },
            orderBy: { createdAt: 'desc' },
        });

        const parsedPayloads = new Map<string, any>();
        const itemIds = new Set<string>();
        const complaintIds = new Set<string>();

        for (const n of notifications) {
            if (!n.payload) continue;
            try {
                const p = JSON.parse(n.payload);
                parsedPayloads.set(n.id, p);
                if (p?.itemId) itemIds.add(String(p.itemId));
                if (p?.complaintId) complaintIds.add(String(p.complaintId));
            } catch {}
        }

        const [leadItems, linkedComplaints] = await Promise.all([
            itemIds.size > 0
                ? prisma.item.findMany({
                    where: { id: { in: Array.from(itemIds) } },
                    include: { user: { select: { id: true, name: true } } },
                })
                : [],
            complaintIds.size > 0
                ? prisma.complaint.findMany({
                    where: { id: { in: Array.from(complaintIds) } },
                    select: { id: true, status: true },
                })
                : [],
        ]);

        const itemMap = new Map<string, any>(leadItems.map((it: any) => [it.id, it]));
        const complaintStatusMap = new Map<string, string>(linkedComplaints.map((c: any) => [c.id, c.status]));

        // Enrich notifications with current complaint status & claim Lead details
        const enrichedNotifications = notifications.map((notification) => {
            const payload = parsedPayloads.get(notification.id);
            if (!payload) return notification;

            const updatedPayload = { ...payload };
            if (payload.complaintId) {
                updatedPayload.complaintStatus = complaintStatusMap.get(String(payload.complaintId)) || 'OPEN';
            }

            const foundItem = payload.itemId ? itemMap.get(String(payload.itemId)) : null;
            const lead = foundItem ? buildLeadFromNotification(notification, updatedPayload, foundItem) : null;

            return {
                ...notification,
                payload: JSON.stringify(updatedPayload),
                ...(lead ? { lead } : {}),
            };
        });

        res.json(enrichedNotifications);
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch notifications' });
    }
});

// Get unread notification count
app.get('/api/notifications/unread-count', authenticateToken, async (req: any, res) => {
    try {
        const count = await prisma.notification.count({
            where: {
                userId: req.user.id,
                read: false
            }
        });
        res.json({ count });
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch unread count' });
    }
});

// Mark notification as read
app.patch('/api/notifications/:id/read', authenticateToken, async (req: any, res) => {
    try {
        const notification = await prisma.notification.update({
            where: { id: req.params.id },
            data: { read: true }
        });
        res.json(notification);
    } catch (error) {
        res.status(500).json({ error: 'Failed to mark notification as read' });
    }
});

// Delete a single notification
app.delete('/api/notifications/:id', authenticateToken, async (req: any, res) => {
    try {
        await prisma.notification.delete({
            where: { id: req.params.id, userId: req.user.id }
        });
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'Failed to delete notification' });
    }
});

// Clear all notifications
app.delete('/api/notifications', authenticateToken, async (req: any, res) => {
    try {
        await prisma.notification.deleteMany({
            where: { userId: req.user.id }
        });
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'Failed to clear notifications' });
    }
});

// ============= Existing Endpoints (Updated with userId optional) =============

// Create Item (Updated to link user)

async function aiMatchComplaintsWithGemini(
    item: { name: string; category: string; location: string; date: string; description?: string },
    complaints: any[]
): Promise<Array<{ complaintId: string; score: number; reason?: string }>> {
    if (!geminiClient || complaints.length === 0) {
        throw new Error('Gemini unavailable');
    }
    const candidates = complaints.slice(0, 40).map((c: any) => ({
        id: c.id,
        name: c.name,
        category: c.category,
        location: c.location,
        date: c.date,
        description: String(c.description || '').slice(0, 140),
    }));

    const prompt = `You are a smart Lost & Found semantic matching engine.
A founder just reported a FOUND item:
${JSON.stringify({
        name: item.name,
        category: item.category,
        location: item.location,
        date: item.date,
        description: item.description || '',
    })}

Compare this found item against these OPEN lost complaints:
${JSON.stringify(candidates)}

Rules:
1. Match ONLY complaints that could realistically be the SAME type of physical object.
2. Recognize synonyms, subtypes, and colloquial terms: e.g. "HeadPhone" / "Headphones" / "Earphones" / "Earbuds" / "Neckband" / "Headset" ARE semantically related audio wearables and SHOULD match each other.
3. NEVER match unrelated items just because words share a substring: e.g. "HeadPhone" MUST NOT match "Phone" or "Smartphone"; "Sunglasses" MUST NOT match "Water Glass".
4. Consider location and date proximity as supporting signals, not as a substitute for item type compatibility.

Return JSON strictly:
{
  "matches": [
    { "complaintId": "id", "score": 85, "reason": "short reason" }
  ]
}
Include only matches with score >= 60. If none match, return { "matches": [] }.`;

    const text = await callGemini(prompt, true);
    const parsed = JSON.parse(text.replace(/```json\s*|\s*```/g, '').trim());
    return Array.isArray(parsed?.matches) ? parsed.matches : [];
}

// Preview matches without creating an item
app.post('/api/items/preview-matches', async (req, res) => {
    try {
        const { name, category, location, date, description } = req.body;
        const matches = await findMatchingComplaints(
            { name, category, location, date, description },
            prisma,
            aiMatchComplaintsWithGemini
        );
        res.json({ matches });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to preview matches' });
    }
});

// Shared helper to find nearby / community / organization users and send AREA_ALERT notifications
async function dispatchAreaAlertNotifications(params: {
    creatorUserId?: string | null;
    excludeUserIds?: Set<string>;
    location?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    notifyRadius?: number | null;
    targetCommunityId?: string | null;
    targetOrganizationId?: string | null;
    title: string;
    body: string;
    url: string;
    payloadData: Record<string, any>;
    logLabel: string;
}): Promise<void> {
    const {
        creatorUserId,
        excludeUserIds,
        location,
        latitude,
        longitude,
        notifyRadius,
        targetCommunityId,
        targetOrganizationId,
        title,
        body,
        url,
        payloadData,
        logLabel,
    } = params;

    if (!location && !targetCommunityId && !targetOrganizationId) return;

    const allUsers = await prisma.user.findMany({
        where: creatorUserId ? { NOT: { id: creatorUserId } } : undefined,
        include: {
            memberships: { include: { community: { select: { organizationId: true } } } },
            orgAdmins: true,
        },
    });

    const radius = Number(notifyRadius) || 5;
    const locTokens = String(location || '')
        .toLowerCase()
        .split(/[\s,]+/)
        .filter(w => w.length >= 4);

    const hasPostCoords = latitude != null && longitude != null && !Number.isNaN(latitude) && !Number.isNaN(longitude);

    const usersToNotify = allUsers.filter((u: any) => {
        if (excludeUserIds?.has(u.id)) return false;

        if (targetCommunityId) {
            return u.memberships.some((m: any) => m.communityId === targetCommunityId && m.role !== 'PENDING');
        }

        if (targetOrganizationId) {
            const isOrgAdmin = u.orgAdmins.some((a: any) => a.organizationId === targetOrganizationId);
            const isOrgCommunityMember = u.memberships.some(
                (m: any) => m.role !== 'PENDING' && m.community?.organizationId === targetOrganizationId
            );
            return isOrgAdmin || isOrgCommunityMember;
        }

        if (hasPostCoords) {
            if (u.latitude != null && u.longitude != null) {
                const distance = calculateDistance(latitude!, longitude!, u.latitude, u.longitude);
                if (distance <= radius) return true;
                if (u.location && locTokens.length > 0 && distance <= Math.max(radius, 15)) {
                    const uLocLower = String(u.location).toLowerCase();
                    if (locTokens.some(tok => uLocLower.includes(tok))) return true;
                }
                return false;
            }
            if (u.location && locTokens.length > 0) {
                const uLocLower = String(u.location).toLowerCase();
                if (locTokens.some(tok => uLocLower.includes(tok))) return true;
            }
            if (isValidExpoPushToken(u.pushToken) || (Array.isArray(u.pushTokens) && u.pushTokens.length > 0)) {
                return true;
            }
            return false;
        }

        return true;
    });

    console.log(`[${logLabel} Notify] Found ${usersToNotify.length} users to notify in "${location || ''}"`);
    if (usersToNotify.length === 0) return;

    await prisma.notification.createMany({
        data: usersToNotify.map(u => ({
            userId: u.id,
            title,
            message: body,
            type: 'AREA_ALERT',
            payload: JSON.stringify(payloadData),
        })),
    });

    await Promise.allSettled(
        usersToNotify.map(async (u: any) => {
            wsBroadcastToUser(u.id, {
                type: 'NEW_NOTIFICATION',
                title,
                message: body,
                url,
                notificationType: 'AREA_ALERT',
            });
            await sendPushToUser(u, title, body, {
                url,
                type: 'AREA_ALERT',
                ...payloadData,
            });
        })
    );
}

app.post('/api/items', async (req, res) => {
    try {
        const { name, category, location, date, description, contactInfo, imageUri, imageUris, questions, userId, latitude, longitude, notifyRadius, targetCommunityId, targetOrganizationId, skipNotifications } = req.body;

        // Handle both imageUri (single) and imageUris (array)
        const images = imageUris || (imageUri ? [imageUri] : []);
        const parsedLat = typeof latitude === 'number' ? latitude : (latitude ? parseFloat(latitude) : null);
        const parsedLon = typeof longitude === 'number' ? longitude : (longitude ? parseFloat(longitude) : null);
        const parsedRadius = notifyRadius ? Number(notifyRadius) : 5;

        // Create the item
        const item = await prisma.item.create({
            data: {
                name: String(name).trim(),
                category: String(category).trim(),
                location: String(location).trim(),
                date,
                description,
                contactInfo,
                imageUris: images,
                questions: {
                    create: questions,
                },
                userId: userId || null, // Link to user if provided
                latitude: parsedLat,
                longitude: parsedLon,
                notifyRadius: parsedRadius,
                targetCommunityId: targetCommunityId || null,
                targetOrganizationId: targetOrganizationId || null,
            },
            include: {
                questions: true,
            },
        });

        // Check for matching complaints (AI semantic matching + heuristic fallback)
        // Reporting a found item ONLY notifies matching complaints (no broad area broadcast).
        const matches = await findMatchingComplaints(
            { name, category, location, date, description },
            prisma,
            aiMatchComplaintsWithGemini
        );

        // Create notification ONLY for matching complaints
        if (matches.length > 0 && !skipNotifications) {
            for (const match of matches) {
                const complaint = match.complaint;
                if (complaint.userId && complaint.userId !== userId) {
                    const complaintUser = await prisma.user.findUnique({ where: { id: complaint.userId } });

                    if (complaintUser) {
                        await notifyUserAction({
                            userId: complaintUser.id,
                            userObj: complaintUser,
                            title: 'Possible Match Found! 🎉',
                            message: `Someone found a "${item.name}" that might match your lost item!`,
                            type: 'MATCH_ALERT',
                            url: `/victim/claim/${item.id}`,
                            payload: { itemId: item.id, complaintId: complaint.id },
                        });
                    }
                }
            }
        }

        res.json({
            item,
            matches: matches.map(m => ({
                complaintId: m.complaintId,
                complaint: m.complaint,
                score: m.score,
                matchedFields: m.matchedFields,
            })),
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to create item' });
    }
});

// Create Complaint (Updated with optional phone, exposePhoneNumber, and reliable cross-platform push notifications)
app.post('/api/complaints', async (req, res) => {
    try {
        const {
            name,
            category,
            location,
            date,
            description,
            contactInfo,
            exposePhoneNumber,
            imageUris,
            userId,
            cashPrize,
            latitude,
            longitude,
            notifyRadius,
            targetCommunityId,
            targetOrganizationId
        } = req.body;

        const cleanContact = (contactInfo && String(contactInfo).trim()) || null;
        const canExposePhone = Boolean(exposePhoneNumber) && Boolean(cleanContact);

        const complaint = await prisma.complaint.create({
            data: {
                name: String(name).trim(),
                category: String(category).trim(),
                location: String(location).trim(),
                date,
                description: description || '',
                contactInfo: cleanContact,
                exposePhoneNumber: canExposePhone,
                imageUris: imageUris ? JSON.stringify(imageUris) : '[]',
                userId: userId || null,
                cashPrize: cashPrize || null,
                latitude: typeof latitude === 'number' ? latitude : (latitude ? parseFloat(latitude) : null),
                longitude: typeof longitude === 'number' ? longitude : (longitude ? parseFloat(longitude) : null),
                notifyRadius: notifyRadius || 5,
                targetCommunityId: targetCommunityId || null,
                targetOrganizationId: targetOrganizationId || null,
            },
        });

        // Notify relevant users BEFORE finalizing response so push delivery never gets cut off
        try {
            await dispatchAreaAlertNotifications({
                creatorUserId: userId || null,
                location,
                latitude: complaint.latitude,
                longitude: complaint.longitude,
                notifyRadius: complaint.notifyRadius,
                targetCommunityId,
                targetOrganizationId,
                title: 'New Lost Item Nearby 📍',
                body: `Someone lost a "${name}" near ${location}. Check if you can help!`,
                url: `/founder/complaint-detail?id=${complaint.id}`,
                payloadData: { complaintId: complaint.id, location },
                logLabel: 'Complaint',
            });
        } catch (notifyError) {
            console.error('Error sending complaint notifications:', notifyError);
        }

        res.json(complaint);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to create complaint' });
    }
});

// ... (Rest of existing endpoints remain same)

function filterVisibleItems<T extends {
    targetCommunityId?: string | null;
    targetOrganizationId?: string | null;
    notifyRadius?: number | null;
    latitude?: number | null;
    longitude?: number | null;
}>(items: T[], currentUser: any): T[] {
    return items.filter(item => {
        if (item.targetCommunityId) {
            if (!currentUser) return false;
            const isMember = currentUser.memberships.some((m: any) =>
                m.communityId === item.targetCommunityId &&
                (m.role === 'MEMBER' || m.role === 'ADMIN')
            );
            if (!isMember) return false;
        }
        if (item.targetOrganizationId) {
            if (!currentUser) return false;
            const isAdmin = currentUser.orgAdmins?.some((o: any) => o.organizationId === item.targetOrganizationId);
            const isCommMember = currentUser.memberships?.some(
                (m: any) => (m.role === 'MEMBER' || m.role === 'ADMIN') && m.community?.organizationId === item.targetOrganizationId
            );
            if (!isAdmin && !isCommMember) return false;
        }
        if (item.notifyRadius && item.latitude && item.longitude && !item.targetCommunityId && !item.targetOrganizationId) {
            if (!currentUser || !currentUser.latitude || !currentUser.longitude) return false;
            const distance = calculateDistance(item.latitude, item.longitude, currentUser.latitude, currentUser.longitude);
            if (distance > item.notifyRadius) return false;
        }
        return true;
    });
}

function tokenizeSearchText(value?: string | null): string[] {
    if (!value) return [];
    const stopWords = new Set(['the', 'and', 'for', 'with', 'near', 'from', 'lost', 'found', 'item', 'my', 'a', 'an', 'in', 'at', 'on', 'of', 'to']);
    return value
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(t => t.length >= 2 && !stopWords.has(t));
}

function scoreItemLocally(item: any, query: { name: string; category?: string; location?: string; description?: string }): number {
    const itemName = (item.name || '').toLowerCase();
    const itemCat = (item.category || '').toLowerCase();
    const itemLoc = (item.location || '').toLowerCase();
    const itemDesc = (item.description || '').toLowerCase();
    const qName = query.name.toLowerCase();
    const qLoc = (query.location || '').toLowerCase();
    let score = 0;
    if (qName && (itemName.includes(qName) || qName.includes(itemName))) score += 50;
    for (const tok of tokenizeSearchText(query.name)) {
        if (itemName.includes(tok)) score += 30;
        else if (itemDesc.includes(tok) || itemCat.includes(tok)) score += 12;
    }
    if (query.category && itemCat === query.category.toLowerCase()) score += 15;
    for (const tok of tokenizeSearchText(qLoc)) {
        if (itemLoc.includes(tok)) score += 15;
    }
    for (const tok of tokenizeSearchText(query.description)) {
        if (itemDesc.includes(tok) || itemName.includes(tok)) score += 8;
    }
    return score;
}

// List Items (with search)

// AI-Powered Semantic Item Search
app.post('/api/items/ai-search', async (req, res) => {
    try {
        let currentUser: any = null;
        const authHeader = req.headers['authorization'];
        if (authHeader) {
            const token = authHeader.split(' ')[1];
            if (token) {
                try {
                    const decoded = jwt.verify(token, JWT_SECRET) as any;
                    currentUser = await prisma.user.findUnique({
                        where: { id: decoded.id },
                        include: {
                            memberships: { include: { community: { select: { organizationId: true } } } },
                            orgAdmins: true,
                        }
                    });
                } catch (e) {
                    // Ignore, continue as guest
                }
            }
        }

        const name = String(req.body?.name || '').trim();
        const category = String(req.body?.category || '').trim();
        const location = String(req.body?.location || '').trim();
        const description = String(req.body?.description || '').trim();
        const excludeClaimed = req.body?.excludeClaimed !== false;

        if (!name && !description && !location) {
            return res.json([]);
        }

        const where: any = {};
        if (currentUser) {
            where.userId = { not: currentUser.id };
        }
        if (excludeClaimed) {
            where.status = { in: ['OPEN', 'REOPENED'] };
        }

        let items = await prisma.item.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            take: 80,
            include: { questions: true },
        });

        items = filterVisibleItems(items, currentUser);
        if (items.length === 0) {
            return res.json([]);
        }

        const scoredLocal = items
            .map(item => ({ item, score: scoreItemLocally(item, { name, category, location, description }) }))
            .sort((a, b) => b.score - a.score);

        // Send top candidates (mix of best local matches + recent items for semantic synonyms)
        const candidatePool = scoredLocal.slice(0, 30).map(s => s.item);

        if (process.env.GEMINI_API_KEY) {
            try {
                const compactCandidates = candidatePool.map(i => ({
                    id: i.id,
                    name: i.name,
                    category: i.category,
                    location: i.location,
                    description: (i.description || '').slice(0, 180),
                    date: i.date,
                }));
                const prompt = `You are a lost-and-found matching engine. Compare the user's LOST item query with the FOUND items list.
LOST ITEM QUERY:
- Name: "${name}"
- Category: "${category}"
- Location: "${location}"
- Description: "${description}"

FOUND ITEMS:
${JSON.stringify(compactCandidates)}

Return ONLY valid JSON: {"matches": [{"id": "<item id>", "score": <0-100>}]}.
Include items that are likely the same or similar type of item (e.g. "BAG" matches "HAND BAG", "BACKPACK", "PURSE"; "PHONE" matches "MOBILE", "IPHONE"), factoring in name similarity, description details, category, and location proximity.
Only include items with score >= 35, sorted from highest score to lowest.`;
                const raw = await callGemini(prompt, true);
                const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
                const parsed = JSON.parse(cleaned);
                if (Array.isArray(parsed?.matches) && parsed.matches.length > 0) {
                    const byId = new Map(candidatePool.map(i => [i.id, i]));
                    const aiMatched = parsed.matches
                        .filter((m: any) => m && typeof m.id === 'string' && (typeof m.score !== 'number' || m.score >= 35))
                        .map((m: any) => byId.get(m.id))
                        .filter(Boolean);
                    if (aiMatched.length > 0) {
                        return res.json(aiMatched);
                    }
                }
            } catch (aiErr: any) {
                console.log('AI search fallback to local fuzzy:', aiErr?.message);
            }
        }

        // Local fuzzy fallback: require at least a name/token match (score >= 15)
        const fallback = scoredLocal.filter(s => s.score >= 15).map(s => s.item);
        return res.json(fallback);
    } catch (error) {
        console.error('AI search error:', error);
        res.status(500).json({ error: 'Failed to search items' });
    }
});

app.get('/api/items', async (req, res) => {
    try {
        let currentUser: any = null;
        const authHeader = req.headers['authorization'];
        if (authHeader) {
            const token = authHeader.split(' ')[1];
            if (token) {
                try {
                    const decoded = jwt.verify(token, JWT_SECRET) as any;
                    currentUser = await prisma.user.findUnique({
                        where: { id: decoded.id },
                        include: {
                            memberships: { include: { community: { select: { organizationId: true } } } },
                            orgAdmins: true,
                        }
                    });
                } catch (e) {
                    // Ignore, continue as guest
                }
            }
        }

        const { query, claimedBy, excludeClaimed, communityId, orgId, lat, lng, radius } = req.query;
        let where: any = {};

        if (currentUser) {
            where.userId = { not: currentUser.id };
        }

        if (query) {
            const q = String(query).trim();
            where.OR = [
                { name: { contains: q, mode: 'insensitive' as const } },
                { category: { contains: q, mode: 'insensitive' as const } },
                { location: { contains: q, mode: 'insensitive' as const } },
            ];
        }

        if (communityId) {
            where.targetCommunityId = String(communityId);
        } else if (orgId) {
            where.targetOrganizationId = String(orgId);
        }

        if (claimedBy) {
            where.claimedByUserId = String(claimedBy);
        }

        if (excludeClaimed === 'true') {
            where.status = { in: ['OPEN', 'REOPENED'] };
        }

        let items = await prisma.item.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            include: { questions: true },
        });

        items = filterVisibleItems(items, currentUser);

        // Apply radius filter if provided and not filtering by community/org
        if (lat && lng && radius && !communityId && !orgId) {
            const userLat = parseFloat(String(lat));
            const userLng = parseFloat(String(lng));
            const searchRadius = parseFloat(String(radius));
            
            items = items.filter(item => {
                if (item.latitude && item.longitude) {
                    const distance = calculateDistance(userLat, userLng, item.latitude, item.longitude);
                    return distance <= searchRadius;
                }
                return true; // If item has no coordinates, we keep it as a fallback
            });
        }

        res.json(items);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to fetch items' });
    }
});

// Get Item by ID
app.get('/api/items/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const item = await prisma.item.findUnique({
            where: { id },
            include: { questions: true },
        });
        if (!item) {
            return res.status(404).json({ error: 'Item not found' });
        }
        res.json(item);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to fetch item' });
    }
});

// List Complaints (with search)
app.get('/api/complaints', async (req, res) => {
    try {
        let currentUser: any = null;
        const authHeader = req.headers['authorization'];
        if (authHeader) {
            const token = authHeader.split(' ')[1];
            if (token) {
                try {
                    const decoded = jwt.verify(token, JWT_SECRET) as any;
                    currentUser = await prisma.user.findUnique({ where: { id: decoded.id } });
                } catch (e) {
                    // Ignore, continue as guest
                }
            }
        }

        const { query, communityId, orgId, lat, lng, radius } = req.query;
        let where: any = { status: 'OPEN' };

        if (currentUser) {
            where.userId = { not: currentUser.id };
        }

        if (query) {
            const q = String(query).trim();
            where.OR = [
                { name: { contains: q, mode: 'insensitive' as const } },
                { category: { contains: q, mode: 'insensitive' as const } },
                { location: { contains: q, mode: 'insensitive' as const } },
            ];
        }

        if (communityId) {
            where.targetCommunityId = String(communityId);
        } else if (orgId) {
            where.targetOrganizationId = String(orgId);
        }

        let complaints = await prisma.complaint.findMany({
            where,
            orderBy: { createdAt: 'desc' },
        });

        const rawLat = lat !== undefined ? parseFloat(String(lat)) : currentUser?.latitude;
        const rawLng = lng !== undefined ? parseFloat(String(lng)) : currentUser?.longitude;
        const hasValidCoords =
            typeof rawLat === 'number' &&
            Number.isFinite(rawLat) &&
            typeof rawLng === 'number' &&
            Number.isFinite(rawLng);

        let enrichedComplaints = complaints.map((complaint: any) => {
            const hasComplaintCoords =
                typeof complaint.latitude === 'number' &&
                Number.isFinite(complaint.latitude) &&
                typeof complaint.longitude === 'number' &&
                Number.isFinite(complaint.longitude);
            const distanceKm = hasValidCoords && hasComplaintCoords
                ? Number(calculateDistance(rawLat, rawLng, complaint.latitude, complaint.longitude).toFixed(2))
                : null;
            return { ...complaint, distanceKm };
        });

        // Apply radius filter if provided and not filtering by community/org
        if (radius !== undefined && !communityId && !orgId && hasValidCoords) {
            const searchRadius = parseFloat(String(radius));
            if (Number.isFinite(searchRadius) && searchRadius > 0) {
                enrichedComplaints = enrichedComplaints.filter(
                    (c: any) => c.distanceKm !== null && c.distanceKm <= searchRadius
                );
            }
        }

        // Order by nearest distance first when caller coordinates are available
        if (hasValidCoords) {
            enrichedComplaints.sort((a: any, b: any) => {
                if (a.distanceKm !== null && b.distanceKm !== null) {
                    return a.distanceKm - b.distanceKm;
                }
                if (a.distanceKm !== null) return -1;
                if (b.distanceKm !== null) return 1;
                return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
            });
        }

        const sanitizedComplaints = enrichedComplaints.map((c: any) => ({
            ...c,
            contactInfo: (c.exposePhoneNumber || (currentUser && c.userId === currentUser.id)) ? c.contactInfo : null,
        }));

        res.json(sanitizedComplaints);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to fetch complaints' });
    }
});

// Get Complaint by ID
app.get('/api/complaints/:id', async (req, res) => {
    try {
        let requesterId: string | null = null;
        const authHeader = req.headers['authorization'];
        if (authHeader) {
            const token = authHeader.split(' ')[1];
            if (token) {
                try {
                    const decoded = jwt.verify(token, JWT_SECRET) as any;
                    requesterId = decoded.id;
                } catch {}
            }
        }

        const { id } = req.params;
        const complaint: any = await prisma.complaint.findUnique({
            where: { id },
            include: { user: { select: { id: true, name: true } } },
        });
        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found' });
        }

        const isOwner = requesterId && complaint.userId === requesterId;
        if (!complaint.exposePhoneNumber && !isOwner) {
            complaint.contactInfo = null;
        }
        res.json(complaint);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to fetch complaint' });
    }
});

// Update Item (Status and Details)
app.patch('/api/items/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { status, name, category, location, date, description, contactInfo, imageUris, questions, notifyRadius, targetCommunityId, targetOrganizationId } = req.body;

        const data: any = {};
        if (status !== undefined) data.status = status;
        if (name !== undefined) data.name = name;
        if (category !== undefined) data.category = category;
        if (location !== undefined) data.location = location;
        if (date !== undefined) data.date = date;
        if (description !== undefined) data.description = description;
        if (contactInfo !== undefined) data.contactInfo = contactInfo;
        if (notifyRadius !== undefined) data.notifyRadius = notifyRadius;
        if (targetCommunityId !== undefined) data.targetCommunityId = targetCommunityId;
        if (targetOrganizationId !== undefined) data.targetOrganizationId = targetOrganizationId;

        // Handle images array
        if (imageUris) {
            // Prisma expects string[] for scalar list
            data.imageUris = imageUris;
        }

        // Handle nested questions update if provided
        if (questions) {
            data.questions = {
                deleteMany: {}, // Delete all existing questions
                create: questions.map((q: any) => ({
                    question: q.question,
                    answer: q.answer
                }))
            };
        }

        const item = await prisma.item.update({
            where: { id },
            data,
            include: { questions: true }
        });
        res.json(item);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to update item' });
    }
});

// Update Complaint Status (with founder notification)
app.patch('/api/complaints/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { status, closureReason, reopenReason, resolvedAt, name, category, location, date, description, contactInfo, exposePhoneNumber, imageUris, notifyRadius, targetCommunityId, targetOrganizationId } = req.body;

        // Get the current complaint to check if status is changing
        const currentComplaint = await prisma.complaint.findUnique({ where: { id } });
        if (!currentComplaint) {
            return res.status(404).json({ error: 'Complaint not found' });
        }

        const previousStatus = currentComplaint.status;
        const data: any = {};
        if (status) data.status = status;
        if (closureReason) data.closureReason = closureReason;
        if (reopenReason) data.reopenReason = reopenReason;
        if (resolvedAt) data.resolvedAt = resolvedAt;

        // Allow updating content fields
        if (name !== undefined) data.name = name;
        if (category !== undefined) data.category = category;
        if (location !== undefined) data.location = location;
        if (date !== undefined) data.date = date;
        if (description !== undefined) data.description = description;
        if (contactInfo !== undefined) data.contactInfo = (contactInfo && String(contactInfo).trim()) || null;
        if (exposePhoneNumber !== undefined) {
            const resultingContact = contactInfo !== undefined ? contactInfo : currentComplaint.contactInfo;
            data.exposePhoneNumber = Boolean(exposePhoneNumber) && Boolean(resultingContact && String(resultingContact).trim());
        }
        if (notifyRadius !== undefined) data.notifyRadius = notifyRadius;
        if (targetCommunityId !== undefined) data.targetCommunityId = targetCommunityId;
        if (targetOrganizationId !== undefined) data.targetOrganizationId = targetOrganizationId;
        if (imageUris !== undefined) data.imageUris = typeof imageUris === 'string' ? imageUris : JSON.stringify(imageUris);

        const complaint = await prisma.complaint.update({
            where: { id },
            data,
        });

        // If status changed to CLOSED, check if there's a linked notification and notify the founder
        if (status === 'CLOSED' && previousStatus !== 'CLOSED') {
            // Find the notification that has this complaint to get the founder's item
            const victimNotifications = await prisma.notification.findMany({
                where: {
                    userId: currentComplaint.userId || undefined,
                    type: 'CLAIM_REQUEST'
                }
            });

            console.log(`Looking for notifications for complaint ${id}, found ${victimNotifications.length}`);

            for (const notification of victimNotifications) {
                try {
                    const payload = JSON.parse(notification.payload || '{}');
                    console.log(`Checking notification payload:`, payload);
                    if (payload.complaintId === id && payload.itemId) {
                        // Get the item to find founder
                        const item = await prisma.item.findUnique({ where: { id: payload.itemId } });
                        console.log(`Found item:`, item?.id, item?.status);
                        if (item && item.userId) {
                            // Determine if this was a Claim (via verification) or intentional close
                            const isClaim = closureReason === 'Founder contacted via Notification';
                            const newStatus = isClaim ? 'CLAIMED' : 'CLOSED';

                            // Update item status
                            await prisma.item.update({
                                where: { id: payload.itemId },
                                data: { status: newStatus }
                            });
                            console.log(`Updated item ${payload.itemId} status to ${newStatus}`);

                            // Notify founder that victim closed the complaint (DB + WS + Push)
                            await notifyUserAction({
                                userId: item.userId,
                                title: 'Complaint Closed by Victim',
                                message: `The victim has closed their complaint "${currentComplaint.name}". Reason: ${closureReason || 'No reason provided'}`,
                                type: 'COMPLAINT_CLOSED',
                                url: '/notifications',
                                payload: { complaintId: id, itemId: payload.itemId, reason: closureReason },
                            });
                            console.log(`Created notification for founder ${item.userId}`);
                        }
                        break;
                    }
                } catch (e) {
                    console.error('Error processing notification', e);
                }
            }
        }

        // If reopening a complaint (any status -> OPEN), notify founder if there was a previous notification
        if (status === 'OPEN' && previousStatus !== 'OPEN') {
            const victimNotifications = await prisma.notification.findMany({
                where: {
                    userId: currentComplaint.userId || undefined,
                    type: 'CLAIM_REQUEST'
                }
            });

            console.log(`Looking for notifications for reopening complaint ${id}, found ${victimNotifications.length}`);

            for (const notification of victimNotifications) {
                try {
                    const payload = JSON.parse(notification.payload || '{}');
                    if (payload.complaintId === id && payload.itemId) {
                        const item = await prisma.item.findUnique({ where: { id: payload.itemId } });
                        console.log(`Found item for reopen:`, item?.id, item?.status);
                        if (item && item.userId) {
                            // Update item status to REOPENED
                            await prisma.item.update({
                                where: { id: payload.itemId },
                                data: {
                                    status: 'REOPENED',
                                    reopenReason: reopenReason,
                                    linkedComplaintId: id
                                }
                            });
                            console.log(`Updated item ${payload.itemId} status to REOPENED`);

                            // Notify founder that victim reopened the complaint (DB + WS + Push)
                            await notifyUserAction({
                                userId: item.userId,
                                title: 'Complaint Reopened ⚠️',
                                message: `The victim has reopened their complaint "${currentComplaint.name}". ${reopenReason || ''}`.trim(),
                                type: 'COMPLAINT_REOPENED',
                                url: '/notifications',
                                payload: { complaintId: id, itemId: payload.itemId, reason: reopenReason },
                            });
                        }
                        break;
                    }
                } catch (e) {
                    console.error('Error processing notification', e);
                }
            }
        }

        res.json(complaint);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to update complaint' });
    }
});

// Resolve Complaint (with feedback) - Victim marks complaint as resolved
app.post('/api/complaints/:id/resolve', authenticateToken, async (req: any, res) => {
    try {
        const { id } = req.params;
        const { rating, comment } = req.body;

        // Update complaint to RESOLVED with feedback
        const complaint = await prisma.complaint.update({
            where: { id },
            data: {
                status: 'RESOLVED',
                resolvedAt: new Date(),
                feedbackRating: rating,
                feedbackComment: comment,
                closureReason: 'Item recovered via FindMyThing'
            },
        });

        // Find and update any linked items (from notifications) to RECOVERED
        const notifications = await prisma.notification.findMany({
            where: {
                userId: req.user.id,
                type: 'CLAIM_REQUEST',
            }
        });

        // Find notification with this complaint and update linked item
        for (const notification of notifications) {
            try {
                const payload = JSON.parse(notification.payload || '{}');
                if (payload.complaintId === id && payload.itemId) {
                    const item = await prisma.item.findUnique({ where: { id: payload.itemId } });

                    // Update item to RECOVERED
                    await prisma.item.update({
                        where: { id: payload.itemId },
                        data: {
                            status: 'RECOVERED',
                            recoveredAt: new Date(),
                            feedbackRating: rating,
                            feedbackComment: comment,
                        }
                    });

                    // Notify founder about successful recovery (DB + WS + Push)
                    if (item && item.userId) {
                        const messageText = `The victim has confirmed recovering "${complaint.name}". Thank you for helping!` +
                            (rating ? ` Rating: ${rating}/5` : '') +
                            (comment ? ` Feedback: "${comment}"` : '');

                        await notifyUserAction({
                            userId: item.userId,
                            title: 'Item Successfully Recovered! 🎉',
                            message: messageText,
                            type: 'ITEM_RECOVERED',
                            url: '/notifications',
                            payload: { complaintId: id, itemId: payload.itemId, rating, comment },
                        });
                    }
                    break;
                }
            } catch (e) {
                console.error('Error parsing notification payload', e);
            }
        }

        res.json({ success: true, complaint });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to resolve complaint' });
    }
});

// Notify Owner (Founder -> Victim)
app.post('/api/complaints/:id/notify', authenticateToken, async (req: any, res) => {
    try {
        const { id } = req.params;
        const { questions, description, phone, itemId } = req.body;
        const founderUserId = req.user.id;

        const complaint = await prisma.complaint.findUnique({
            where: { id },
        });

        if (!complaint || !complaint.userId) {
            return res.status(404).json({ error: 'Complaint or owner not found' });
        }

        // Handle Item Linking or Creation
        // Handle Item Linking or Creation
        let finalItemId = itemId;

        // If no confirmed itemId, try to find an existing item for this complaint linkage
        if (!finalItemId) {
            const existingItem = await prisma.item.findFirst({
                where: {
                    userId: founderUserId,
                    linkedComplaintId: id
                }
            });
            if (existingItem) finalItemId = existingItem.id;
        }

        if (!finalItemId) {
            // Create a "Shadow Item" to track this notification
            const newItem = await prisma.item.create({
                data: {
                    name: `Found: ${complaint.name}`,
                    category: complaint.category,
                    location: complaint.location, // Approximate
                    date: new Date().toISOString().split('T')[0],
                    description: description || `Matches complaint: ${complaint.description}`,
                    contactInfo: phone,
                    imageUris: [],
                    userId: founderUserId,
                    status: 'NOTIFIED',
                    linkedComplaintId: id,
                    questions: {
                        create: questions ? questions.map((q: any) => ({
                            question: q.question,
                            answer: q.answer
                        })) : []
                    }
                }
            });
            finalItemId = newItem.id;
        } else {
            // Update existing item status
            await prisma.item.update({
                where: { id: finalItemId },
                data: {
                    status: 'NOTIFIED',
                    linkedComplaintId: id
                }
            });
        }

        // Create or Update notification for the victim
        console.log('Processing notification for user:', complaint.userId, { id, phone });

        const existingNotification = await prisma.notification.findFirst({
            where: {
                userId: complaint.userId,
                type: 'CLAIM_REQUEST',
            }
        });

        // Check if the existing notification is for the same complaint/item
        let notificationToUpdate = null;
        if (existingNotification) {
            const payload = JSON.parse(existingNotification.payload || '{}');
            if (payload.complaintId === id && payload.itemId === finalItemId) {
                notificationToUpdate = existingNotification;
            }
        }

        if (notificationToUpdate) {
            await prisma.notification.update({
                where: { id: notificationToUpdate.id },
                data: {
                    title: 'Item Match Update',
                    message: `The founder has updated their message regarding '${complaint.name}'.`,
                    read: false, // Mark as unread so they see it
                    createdAt: new Date(), // Bump to top
                    payload: JSON.stringify({
                        complaintId: id,
                        founderPhone: phone,
                        questions,
                        description,
                        itemId: finalItemId
                    }),
                }
            });
            console.log('Notification updated');
        } else {
            const notification = await prisma.notification.create({
                data: {
                    userId: complaint.userId,
                    title: 'Someone found your item!',
                    message: `A founder has reached out regarding '${complaint.name}'.`,
                    type: 'CLAIM_REQUEST',
                    payload: JSON.stringify({
                        complaintId: id,
                        founderPhone: phone,
                        questions,
                        description,
                        itemId: finalItemId
                    }),
                },
            });
            console.log('Notification created:', notification);
        }

        // Send live WS + Expo Push Notification to the Victim
        const victimUser = await prisma.user.findUnique({ where: { id: complaint.userId } });
        if (victimUser) {
            wsBroadcastToUser(victimUser.id, {
                type: 'NEW_NOTIFICATION',
                title: 'Someone found your item! 🎉',
                message: `A founder has reached out regarding '${complaint.name}'.`,
                url: '/notifications',
            });
            await sendPushToUser(
                victimUser,
                'Someone found your item! 🎉',
                `A founder has reached out regarding '${complaint.name}'. Open the app to view their message and claim your item.`,
                { url: `/notifications`, type: 'CLAIM_REQUEST' }
            );
        }

        res.json({ success: true, itemId: finalItemId });
    } catch (error: any) {
        console.error('Error in notify endpoint:', error);
        res.status(500).json({
            error: 'Failed to notify owner',
            details: error.message || String(error)
        });
    }
});

// Claim Item
app.post('/api/items/:id/claim', async (req, res) => {
    try {
        const { id } = req.params;
        const { userId } = req.body;

        const item = await prisma.item.update({
            where: { id },
            data: {
                status: 'CLAIMED',
                claimedByUserId: userId,
            },
        });
        if (item.userId && item.userId !== userId) {
            const claimer = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { name: true } }) : null;
            await notifyUserAction({
                userId: item.userId,
                title: 'Reported Item Claimed',
                message: `${claimer?.name || 'Someone'} has confirmed claiming "${item.name}".`,
                type: 'ITEM_CLAIMED',
                url: '/notifications',
                payload: { itemId: item.id, claimedByUserId: userId },
            });
        }
        res.json(item);
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to claim item' });
    }
});

async function createAutoComplaintForItem(userId: string, foundItem: any, draft?: any) {
    const cleanContact = (draft?.contactInfo && String(draft.contactInfo).trim()) || null;
    const canExposePhone = Boolean(draft?.exposePhoneNumber) && Boolean(cleanContact);
    const draftImages = Array.isArray(draft?.imageUris) ? draft.imageUris : [];
    const parsedLat = typeof draft?.latitude === 'number'
        ? draft.latitude
        : (draft?.latitude ? parseFloat(String(draft.latitude)) : foundItem.latitude);
    const parsedLon = typeof draft?.longitude === 'number'
        ? draft.longitude
        : (draft?.longitude ? parseFloat(String(draft.longitude)) : foundItem.longitude);

    return prisma.complaint.create({
        data: {
            name: String(draft?.name || foundItem.name).trim(),
            category: String(draft?.category || foundItem.category || 'Other').trim(),
            location: String(draft?.location || foundItem.location || 'Not specified').trim(),
            date: String(draft?.date || foundItem.date || new Date().toISOString().split('T')[0]),
            description: String(
                draft?.description || foundItem.description || `Claimed matching found item "${foundItem.name}"`
            ),
            contactInfo: cleanContact,
            exposePhoneNumber: canExposePhone,
            imageUris: JSON.stringify(draftImages),
            userId,
            status: 'OPEN',
            cashPrize: draft?.cashPrize ? String(draft.cashPrize).trim() : null,
            latitude: Number.isFinite(parsedLat) ? parsedLat : null,
            longitude: Number.isFinite(parsedLon) ? parsedLon : null,
            notifyRadius: draft?.notifyRadius ? Number(draft.notifyRadius) : 5,
            targetCommunityId: draft?.targetCommunityId || null,
            targetOrganizationId: draft?.targetOrganizationId || null,
        },
    });
}

// Mark item lead as verified (victim passed security questions); auto-creates a Complaint if none is linked yet
app.post('/api/items/:id/mark-verified', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const draft = req.body?.complaintDraft || null;

        const foundItem = await prisma.item.findUnique({ where: { id } });
        if (!foundItem) {
            return res.status(404).json({ error: 'Item not found' });
        }

        const notifs = await prisma.notification.findMany({
            where: { userId, type: { in: ['MATCH_ALERT', 'CLAIM_REQUEST'] } },
        });

        let updated = 0;
        let linkedComplaintId: string | null = null;
        const unlinkedItemNotifs: Array<{ id: string; payload: any }> = [];

        for (const n of notifs) {
            try {
                const payload = n.payload ? JSON.parse(n.payload) : {};
                if (payload.itemId === id) {
                    if (payload.complaintId && !linkedComplaintId) {
                        linkedComplaintId = String(payload.complaintId);
                    } else if (!payload.complaintId) {
                        unlinkedItemNotifs.push({ id: n.id, payload });
                    }
                    await prisma.notification.update({
                        where: { id: n.id },
                        data: { payload: JSON.stringify({ ...payload, verified: true }) },
                    });
                    updated++;
                }
            } catch {}
        }

        // Verify linked complaint still exists
        if (linkedComplaintId) {
            const exists = await prisma.complaint.findUnique({ where: { id: linkedComplaintId }, select: { id: true } });
            if (!exists) linkedComplaintId = null;
        }

        // If no complaint is linked yet (direct claim or claim from search without filing first), file one automatically
        if (!linkedComplaintId) {
            const createdComplaint = await createAutoComplaintForItem(userId, foundItem, draft);
            linkedComplaintId = createdComplaint.id;

            if (unlinkedItemNotifs.length > 0) {
                for (const unlinked of unlinkedItemNotifs) {
                    await prisma.notification.update({
                        where: { id: unlinked.id },
                        data: {
                            payload: JSON.stringify({
                                ...unlinked.payload,
                                verified: true,
                                complaintId: linkedComplaintId,
                            }),
                        },
                    });
                }
            } else {
                await prisma.notification.create({
                    data: {
                        userId,
                        title: 'Claim Lead Linked',
                        message: `Complaint auto-filed for "${createdComplaint.name}" with a verified lead to follow up with the founder.`,
                        type: 'MATCH_ALERT',
                        read: true,
                        payload: JSON.stringify({
                            itemId: foundItem.id,
                            complaintId: linkedComplaintId,
                            verified: true,
                            url: '/account',
                        }),
                    },
                });
            }
            updated = Math.max(updated, 1);
        }

        res.json({ success: true, updated, complaintId: linkedComplaintId });
    } catch (error: any) {
        res.status(500).json({ error: error.message || 'Failed to mark lead verified' });
    }
});

// Save post-call feedback on a claim/complaint lead
app.post('/api/items/:id/lead-feedback', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const { feedback } = req.body;
        const userId = req.user.id;
        if (!feedback || !String(feedback).trim()) {
            return res.status(400).json({ error: 'feedback is required' });
        }

        const cleanFeedback = String(feedback).trim();
        const nowIso = new Date().toISOString();
        const notifs = await prisma.notification.findMany({
            where: { userId, type: { in: ['MATCH_ALERT', 'CLAIM_REQUEST'] } },
        });

        let updated = 0;
        for (const n of notifs) {
            try {
                const payload = n.payload ? JSON.parse(n.payload) : {};
                if (payload.itemId === id) {
                    await prisma.notification.update({
                        where: { id: n.id },
                        data: {
                            payload: JSON.stringify({
                                ...payload,
                                verified: true,
                                callFeedback: cleanFeedback,
                                callFeedbackAt: nowIso,
                            }),
                        },
                    });
                    updated++;
                }
            } catch {}
        }

        // If user somehow lacks a MATCH_ALERT notification for this claimed item, auto-file/link a complaint
        if (updated === 0) {
            const foundItem = await prisma.item.findUnique({ where: { id } });
            if (foundItem) {
                let targetComplaint = await prisma.complaint.findFirst({
                    where: { userId, status: { in: ['OPEN', 'NOTIFIED'] } },
                    orderBy: { createdAt: 'desc' },
                });
                if (!targetComplaint) {
                    targetComplaint = await createAutoComplaintForItem(userId, foundItem);
                }
                await prisma.notification.create({
                    data: {
                        userId,
                        title: 'Claim Lead Update',
                        message: `Call feedback recorded for "${foundItem.name}": ${cleanFeedback}`,
                        type: 'MATCH_ALERT',
                        read: true,
                        payload: JSON.stringify({
                            itemId: foundItem.id,
                            complaintId: targetComplaint.id,
                            verified: true,
                            callFeedback: cleanFeedback,
                            callFeedbackAt: nowIso,
                            url: '/account',
                        }),
                    },
                });
                updated = 1;
            }
        }

        res.json({ success: true, updated, feedback: cleanFeedback });
    } catch (error: any) {
        res.status(500).json({ error: error.message || 'Failed to save lead feedback' });
    }
});

// Recover Item (with feedback)
app.post('/api/items/:id/recover', async (req, res) => {
    try {
        const { id } = req.params;
        const { feedbackRating, feedbackComment } = req.body;

        console.log('Recovering item:', id, req.body);
        const item = await prisma.item.update({
            where: { id },
            data: {
                status: 'RECOVERED',
                recoveredAt: new Date(),
                feedbackRating,
                feedbackComment,
            },
        });
        if (item.userId) {
            const msg = `The owner marked "${item.name}" as recovered!` +
                (feedbackRating ? ` Rating: ${feedbackRating}/5.` : '') +
                (feedbackComment ? ` "${feedbackComment}"` : '');
            await notifyUserAction({
                userId: item.userId,
                title: 'Item Recovered! 🎉',
                message: msg,
                type: 'ITEM_RECOVERED',
                url: '/notifications',
                payload: { itemId: item.id, rating: feedbackRating, comment: feedbackComment },
            });
        }
        console.log('Item recovered:', item);
        res.json(item);
    } catch (error: any) {
        console.error('Error in recover endpoint:', error);
        res.status(500).json({
            error: 'Failed to recover item',
            details: error.message || String(error),
            meta: error.meta // Prisma specific
        });
    }
});

// ============= ORGANIZATION & COMMUNITY =============

// Create Organization
app.post('/api/orgs', authenticateToken, async (req: any, res: any) => {
    try {
        const { name } = req.body;
        const org = await prisma.organization.create({
            data: { name, creatorId: req.user.id }
        });
        await prisma.organizationAdmin.create({
            data: { organizationId: org.id, userId: req.user.id }
        });
        res.json(org);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Delete Organization (org admin or creator only; unlinks communities cleanly)
app.delete('/api/orgs/:orgId', authenticateToken, async (req: any, res: any) => {
    try {
        const { orgId } = req.params;
        const org = await prisma.organization.findUnique({
            where: { id: orgId },
            include: {
                admins: true,
                communities: {
                    include: {
                        members: { where: { role: { not: 'PENDING' } }, select: { userId: true } },
                    },
                },
            },
        });
        if (!org) return res.status(404).json({ error: 'Organization not found' });

        const isAllowed = org.creatorId === req.user.id || org.admins.some((a: any) => a.userId === req.user.id);
        if (!isAllowed) {
            return res.status(403).json({ error: 'Only organization admins can delete this organization' });
        }

        const affectedUserIds = new Set<string>();
        for (const a of org.admins) {
            if (a.userId !== req.user.id) affectedUserIds.add(a.userId);
        }
        for (const c of org.communities) {
            for (const m of c.members) {
                if (m.userId !== req.user.id) affectedUserIds.add(m.userId);
            }
        }

        await prisma.$transaction([
            prisma.community.updateMany({ where: { organizationId: orgId }, data: { organizationId: null } }),
            prisma.complaint.updateMany({ where: { targetOrganizationId: orgId }, data: { targetOrganizationId: null } }),
            prisma.item.updateMany({ where: { targetOrganizationId: orgId }, data: { targetOrganizationId: null } }),
            prisma.organizationAdmin.deleteMany({ where: { organizationId: orgId } }),
            prisma.organization.delete({ where: { id: orgId } }),
        ]);

        const actorName = req.user.name || req.user.phone || 'An admin';
        await Promise.allSettled(
            Array.from(affectedUserIds).map((uid) =>
                notifyUserAction({
                    userId: uid,
                    title: 'Organization Deleted',
                    message: `${actorName} deleted the organization "${org.name}".`,
                    type: 'ORG_UPDATED',
                    url: '/account/organizations',
                    payload: { organizationId: orgId },
                })
            )
        );

        res.json({ success: true, message: 'Organization deleted successfully' });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Get User's Organizations (orgs user administers OR belongs to via any approved community membership)
app.get('/api/users/me/orgs', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const orgs = await prisma.organization.findMany({
            where: {
                OR: [
                    { admins: { some: { userId } } },
                    {
                        communities: {
                            some: {
                                members: {
                                    some: { userId, role: { not: 'PENDING' } }
                                }
                            }
                        }
                    }
                ]
            },
            include: {
                communities: true,
                admins: { select: { userId: true } },
            }
        });
        const enriched = orgs.map((org: any) => ({
            ...org,
            isAdmin: org.admins.some((a: any) => a.userId === userId),
        }));
        res.json(enriched);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Search Communities (public, for join)
app.get('/api/communities/search', authenticateToken, async (req: any, res: any) => {
    try {
        const { q } = req.query;
        const userId: string | undefined = req.user?.id;

        if (!userId) return res.status(401).json({ error: 'Unauthorized' });

        const communities = await prisma.community.findMany({
            where: {
                scope: 'PUBLIC',
                ...(q ? { name: { contains: String(q), mode: 'insensitive' } } : {})
            },
            include: {
                organization: true,
                // Count only non-pending members
                _count: { select: { members: { where: { role: { not: 'PENDING' } } } } }
            },
            take: 20
        });

        // Fetch current user's membership for these communities in a separate safe query
        const communityIds = communities.map((c: any) => c.id);
        const myMemberships = await prisma.communityMember.findMany({
            where: {
                communityId: { in: communityIds },
                userId: userId
            }
        });

        // Map result: tag each community with current user's membership status
        const mapped = communities.map((comm: any) => {
            const membership = myMemberships.find((m: any) => m.communityId === comm.id);
            return {
                ...comm,
                myRole: membership ? membership.role : null, // null = not a member
                memberCount: comm._count?.members ?? 0,
            };
        });

        res.json(mapped);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Get Community Detail with full member list
app.get('/api/communities/:id', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const comm = await prisma.community.findUnique({
            where: { id },
            include: {
                organization: true,
                members: {
                    where: { role: { not: 'PENDING' } },
                    include: {
                        user: { select: { id: true, name: true, email: true } }
                    },
                    orderBy: { createdAt: 'asc' }
                }
            }
        });
        if (!comm) return res.status(404).json({ error: 'Community not found' });
        // Check if requester is a member (non-pending)
        const isMember = comm.members.some((m: any) => m.userId === req.user.id);
        if (!isMember) return res.status(403).json({ error: 'You are not a member of this community' });
        res.json(comm);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Remove member from community (admin) OR leave community (self)
app.delete('/api/communities/:id/members/:userId', authenticateToken, async (req: any, res: any) => {
    try {
        const { id, userId } = req.params;
        const requesterId = req.user.id;

        const requesterMembership = await prisma.communityMember.findFirst({
            where: { communityId: id, userId: requesterId }
        });

        const isAdmin = requesterMembership?.role === 'ADMIN';
        const isSelf = requesterId === userId;

        if (!isSelf && !isAdmin) {
            return res.status(403).json({ error: 'Only admins can remove other members' });
        }

        // Prevent admin from leaving without transferring ownership
        let promotedUserId: string | null = null;
        if (isSelf && isAdmin) {
            const otherMembers = await prisma.communityMember.findMany({
                where: { communityId: id, role: { not: 'PENDING' }, userId: { not: requesterId } },
                orderBy: { createdAt: 'asc' },
            });
            if (otherMembers.length > 0) {
                promotedUserId = otherMembers[0].userId;
                await prisma.communityMember.update({
                    where: { id: otherMembers[0].id },
                    data: { role: 'ADMIN' }
                });
            }
        }

        await prisma.communityMember.deleteMany({
            where: { communityId: id, userId }
        });

        const comm = await prisma.community.findUnique({ where: { id }, select: { name: true } });
        if (!isSelf && comm) {
            await notifyUserAction({
                userId,
                title: 'Removed from Community',
                message: `You were removed from the community "${comm.name}".`,
                type: 'AREA_ALERT',
                url: '/account/communities',
                payload: { communityId: id },
            });
        }
        if (promotedUserId && comm) {
            await notifyUserAction({
                userId: promotedUserId,
                title: 'Community Admin Role',
                message: `You are now an admin of the community "${comm.name}".`,
                type: 'COMMUNITY_ADDED',
                url: `/account/community/${id}`,
                payload: { communityId: id },
            });
        }

        res.json({ message: isSelf ? 'You have left the community' : 'Member removed' });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Create Community
app.post('/api/communities', authenticateToken, async (req: any, res: any) => {
    try {
        const { name, description, organizationId, scope } = req.body;
        const communityScope = (scope === 'PRIVATE') ? 'PRIVATE' : 'PUBLIC';
        const comm = await prisma.community.create({
            data: { name, description, organizationId: organizationId || null, creatorId: req.user.id, scope: communityScope }
        });
        await prisma.communityMember.create({
            data: { communityId: comm.id, userId: req.user.id, role: 'ADMIN' }
        });
        res.json(comm);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Delete Community (community admin or creator only)
app.delete('/api/communities/:id', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const comm = await prisma.community.findUnique({
            where: { id },
            include: { members: true },
        });
        if (!comm) return res.status(404).json({ error: 'Community not found' });

        const isAllowed = comm.creatorId === req.user.id ||
            comm.members.some((m: any) => m.userId === req.user.id && m.role === 'ADMIN');
        if (!isAllowed) {
            return res.status(403).json({ error: 'Only community admins can delete this community' });
        }

        const affectedUserIds = comm.members
            .filter((m: any) => m.role !== 'PENDING' && m.userId !== req.user.id)
            .map((m: any) => m.userId);

        await prisma.$transaction([
            prisma.complaint.updateMany({ where: { targetCommunityId: id }, data: { targetCommunityId: null } }),
            prisma.item.updateMany({ where: { targetCommunityId: id }, data: { targetCommunityId: null } }),
            prisma.communityMember.deleteMany({ where: { communityId: id } }),
            prisma.community.delete({ where: { id } }),
        ]);

        const actorName = req.user.name || req.user.phone || 'An admin';
        await Promise.allSettled(
            affectedUserIds.map((uid: string) =>
                notifyUserAction({
                    userId: uid,
                    title: 'Community Deleted',
                    message: `${actorName} deleted the community "${comm.name}".`,
                    type: 'AREA_ALERT',
                    url: '/account/communities',
                    payload: { communityId: id },
                })
            )
        );

        res.json({ success: true, message: 'Community deleted successfully' });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Get User's Communities
app.get('/api/users/me/communities', authenticateToken, async (req: any, res: any) => {
    try {
        const comms = await prisma.community.findMany({
            where: { members: { some: { userId: req.user.id } } },
            include: { organization: true, members: { include: { user: { select: { id: true, name: true, email: true } } } } }
        });
        res.json(comms);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Add Members to Community (Bulk)
app.post('/api/communities/:id/members/bulk', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const { identifiers } = req.body; // Array of phone numbers

        if (!Array.isArray(identifiers)) {
            return res.status(400).json({ error: "identifiers must be an array" });
        }

        const comm = await prisma.community.findUnique({ where: { id } });
        if (!comm) return res.status(404).json({ error: 'Community not found' });

        const adderName = req.user.name || req.user.phone || 'A community admin';
        const added: string[] = [];
        const alreadyMembers: string[] = [];
        const notFound: string[] = [];

        for (const phone of identifiers) {
            const cleanPhone = phone.replace(/[^0-9+]/g, '');
            const userToAdd = await prisma.user.findFirst({
                where: { phone: cleanPhone }
            });

            if (!userToAdd) {
                notFound.push(phone);
                continue;
            }

            const existing = await prisma.communityMember.findFirst({
                where: { communityId: id, userId: userToAdd.id }
            });

            if (existing) {
                if (existing.role === 'PENDING') {
                    await prisma.communityMember.update({
                        where: { id: existing.id },
                        data: { role: 'MEMBER' }
                    });
                    added.push(phone);
                    if (userToAdd.id !== req.user.id) {
                        await notifyUserAction({
                            userId: userToAdd.id,
                            userObj: userToAdd,
                            title: 'Added to Community 🎉',
                            message: `${adderName} added you to community "${comm.name}".`,
                            type: 'COMMUNITY_ADDED',
                            url: `/account/community/${id}`,
                            payload: { communityId: id },
                        });
                    }
                    continue;
                }
                alreadyMembers.push(phone);
                continue;
            }

            await prisma.communityMember.create({
                data: { communityId: id, userId: userToAdd.id, role: 'MEMBER' }
            });
            added.push(phone);

            if (userToAdd.id !== req.user.id) {
                await notifyUserAction({
                    userId: userToAdd.id,
                    userObj: userToAdd,
                    title: 'Added to Community 🎉',
                    message: `${adderName} added you to community "${comm.name}".`,
                    type: 'COMMUNITY_ADDED',
                    url: `/account/community/${id}`,
                    payload: { communityId: id },
                });
            }
        }

        res.json({ added, alreadyMembers, notFound });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Join Community Request
app.post('/api/communities/:id/join-request', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const comm = await prisma.community.findUnique({ where: { id } });
        if (!comm) return res.status(404).json({ error: 'Community not found' });

        const existing = await prisma.communityMember.findFirst({
            where: { communityId: id, userId: req.user.id }
        });
        if (existing) return res.status(400).json({ error: 'Already a member or request pending' });

        const member = await prisma.communityMember.create({
            data: { communityId: id, userId: req.user.id, role: 'PENDING' }
        });

        // Notify all community admins via DB + WS + Push
        const admins = await prisma.communityMember.findMany({
            where: { communityId: id, role: 'ADMIN' },
            include: { user: true }
        });
        const requesterName = req.user.name || req.user.phone || req.user.email || 'Someone';
        await Promise.allSettled(
            admins
                .filter((a: any) => a.user && a.user.id !== req.user.id)
                .map((a: any) =>
                    notifyUserAction({
                        userId: a.user.id,
                        userObj: a.user,
                        title: 'New Join Request 🔔',
                        message: `${requesterName} wants to join your community "${comm.name}".`,
                        type: 'JOIN_REQUEST',
                        url: '/account/communities',
                        payload: { communityId: id, requestUserId: req.user.id },
                    })
                )
        );
        res.json({ message: 'Join request sent', member });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Join Community via Invite Link (auto-adds as MEMBER and notifies community admins)
app.post('/api/communities/:id/join-invite', authenticateToken, async (req: any, res: any) => {
    try {
        const { id } = req.params;
        const comm = await prisma.community.findUnique({ where: { id } });
        if (!comm) return res.status(404).json({ error: 'Community not found' });

        const existing = await prisma.communityMember.findFirst({
            where: { communityId: id, userId: req.user.id }
        });

        let newlyJoined = false;
        if (existing) {
            if (existing.role === 'PENDING') {
                await prisma.communityMember.update({
                    where: { id: existing.id },
                    data: { role: 'MEMBER' }
                });
                newlyJoined = true;
            }
        } else {
            await prisma.communityMember.create({
                data: { communityId: id, userId: req.user.id, role: 'MEMBER' }
            });
            newlyJoined = true;
        }

        if (newlyJoined) {
            const admins = await prisma.communityMember.findMany({
                where: { communityId: id, role: 'ADMIN' },
                include: { user: true }
            });
            const joinerName = req.user.name || req.user.phone || 'Someone';
            await Promise.allSettled(
                admins
                    .filter((a: any) => a.user && a.user.id !== req.user.id)
                    .map((a: any) =>
                        notifyUserAction({
                            userId: a.user.id,
                            userObj: a.user,
                            title: 'New Community Member 👋',
                            message: `${joinerName} joined "${comm.name}" via your invite link.`,
                            type: 'COMMUNITY_ADDED',
                            url: `/account/community/${id}`,
                            payload: { communityId: id, requestUserId: req.user.id },
                        })
                    )
            );
            return res.json({ joined: true, alreadyMember: false, community: { id: comm.id, name: comm.name } });
        }

        return res.json({ joined: false, alreadyMember: true, community: { id: comm.id, name: comm.name } });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Accept/Reject Join Request
app.patch('/api/communities/:id/members/:userId', authenticateToken, async (req: any, res: any) => {
    try {
        const { id, userId } = req.params;
        const { action } = req.body; // 'ACCEPT' or 'REJECT'

        // Check requester is admin
        const isAdmin = await prisma.communityMember.findFirst({
            where: { communityId: id, userId: req.user.id, role: 'ADMIN' }
        });
        if (!isAdmin) return res.status(403).json({ error: 'Only admins can approve requests' });

        const comm = await prisma.community.findUnique({ where: { id }, select: { name: true } });

        if (action === 'ACCEPT') {
            await prisma.communityMember.updateMany({
                where: { communityId: id, userId },
                data: { role: 'MEMBER' }
            });
            if (userId !== req.user.id && comm) {
                await notifyUserAction({
                    userId,
                    title: 'Join Request Approved 🎉',
                    message: `You have been added to the community "${comm.name}".`,
                    type: 'COMMUNITY_ADDED',
                    url: `/account/community/${id}`,
                    payload: { communityId: id },
                });
            }
            res.json({ message: 'Member accepted' });
        } else {
            await prisma.communityMember.deleteMany({
                where: { communityId: id, userId }
            });
            if (userId !== req.user.id && comm) {
                await notifyUserAction({
                    userId,
                    title: 'Join Request Declined',
                    message: `Your request to join "${comm.name}" was declined.`,
                    type: 'JOIN_REJECTED',
                    url: '/account/communities',
                    payload: { communityId: id },
                });
            }
            res.json({ message: 'Request rejected' });
        }
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});


// Add Community to Organization (enforces single-organization membership & notifies community members)
app.patch('/api/orgs/:orgId/communities/:commId', authenticateToken, async (req: any, res: any) => {
    try {
        const { orgId, commId } = req.params;
        const isAdmin = await prisma.organizationAdmin.findFirst({
            where: { organizationId: orgId, userId: req.user.id }
        });
        if (!isAdmin) return res.status(403).json({ error: 'Only org admins can add communities' });

        const [org, existingComm] = await Promise.all([
            prisma.organization.findUnique({ where: { id: orgId } }),
            prisma.community.findUnique({
                where: { id: commId },
                include: { members: { where: { role: { not: 'PENDING' } }, select: { userId: true } } },
            }),
        ]);
        if (!existingComm) return res.status(404).json({ error: 'Community not found' });
        if (existingComm.organizationId && existingComm.organizationId !== orgId) {
            return res.status(409).json({
                error: 'This community is already linked to another organization. Remove it from that organization first.'
            });
        }

        const comm = await prisma.community.update({
            where: { id: commId },
            data: { organizationId: orgId }
        });

        await Promise.allSettled(
            (existingComm.members || [])
                .filter((m: any) => m.userId !== req.user.id)
                .map((m: any) =>
                    notifyUserAction({
                        userId: m.userId,
                        title: 'Added to Organization',
                        message: `Your community "${existingComm.name}" was added to organization "${org?.name || 'Organization'}".`,
                        type: 'ORG_UPDATED',
                        url: '/account/organizations',
                        payload: { organizationId: orgId, communityId: commId },
                    })
                )
        );

        res.json(comm);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Remove Community from Organization
app.delete('/api/orgs/:orgId/communities/:commId', authenticateToken, async (req: any, res: any) => {
    try {
        const { orgId, commId } = req.params;
        const isAdmin = await prisma.organizationAdmin.findFirst({
            where: { organizationId: orgId, userId: req.user.id }
        });
        if (!isAdmin) return res.status(403).json({ error: 'Only org admins can remove communities' });

        const [org, existingComm] = await Promise.all([
            prisma.organization.findUnique({ where: { id: orgId } }),
            prisma.community.findUnique({
                where: { id: commId },
                include: { members: { where: { role: { not: 'PENDING' } }, select: { userId: true } } },
            }),
        ]);
        if (!existingComm) return res.status(404).json({ error: 'Community not found' });
        if (existingComm.organizationId !== orgId) {
            return res.status(400).json({ error: 'Community is not in this organization' });
        }

        const comm = await prisma.community.update({
            where: { id: commId },
            data: { organizationId: null }
        });

        await Promise.allSettled(
            (existingComm.members || [])
                .filter((m: any) => m.userId !== req.user.id)
                .map((m: any) =>
                    notifyUserAction({
                        userId: m.userId,
                        title: 'Organization Updated',
                        message: `Community "${existingComm.name}" was removed from organization "${org?.name || 'Organization'}".`,
                        type: 'ORG_UPDATED',
                        url: '/account/organizations',
                        payload: { organizationId: orgId, communityId: commId },
                    })
                )
        );

        res.json(comm);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Get pending join requests for communities I admin
app.get('/api/users/me/pending-requests', authenticateToken, async (req: any, res: any) => {
    try {
        const adminOf = await prisma.communityMember.findMany({
            where: { userId: req.user.id, role: 'ADMIN' }
        });
        const communityIds = adminOf.map((m: any) => m.communityId);
        const pending = await prisma.communityMember.findMany({
            where: { communityId: { in: communityIds }, role: 'PENDING' },
            include: { user: { select: { id: true, name: true, email: true } }, community: true }
        });
        res.json(pending);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// ====== Chat REST API ======

// Create or get existing conversation
app.post('/api/conversations', authenticateToken, async (req: any, res: any) => {
    try {
        const { recipientId, complaintId } = req.body;
        const initiatorId = req.user.id;

        if (initiatorId === recipientId) return res.status(400).json({ error: 'Cannot chat with yourself' });

        // Always group conversations by user pair (not by item/complaint)
        let conversation = await prisma.conversation.findFirst({
            where: {
                OR: [
                    { initiatorId, recipientId },
                    { initiatorId: recipientId, recipientId: initiatorId }
                ]
            },
            orderBy: { updatedAt: 'desc' },
            include: { initiator: { select: { id: true, name: true } }, recipient: { select: { id: true, name: true } }, messages: { orderBy: { createdAt: 'asc' }, take: 1 } }
        });

        if (!conversation) {
            conversation = await prisma.conversation.create({
                data: { initiatorId, recipientId, complaintId: complaintId || null },
                include: { initiator: { select: { id: true, name: true } }, recipient: { select: { id: true, name: true } }, messages: { orderBy: { createdAt: 'asc' }, take: 1 } }
            });
        }

        res.json(conversation);
    } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Get all conversations for me (grouped 1-per-user)
app.get('/api/conversations', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const conversations = await prisma.conversation.findMany({
            where: { OR: [{ initiatorId: userId }, { recipientId: userId }] },
            include: {
                initiator: { select: { id: true, name: true } },
                recipient: { select: { id: true, name: true } },
                messages: { orderBy: { createdAt: 'desc' }, take: 1 },
            },
            orderBy: { updatedAt: 'desc' }
        });
        const byOtherUser = new Map<string, any>();
        for (const c of conversations) {
            const otherId = c.initiatorId === userId ? c.recipientId : c.initiatorId;
            const existing = byOtherUser.get(otherId);
            if (!existing) {
                byOtherUser.set(otherId, c);
            } else if ((!existing.messages || existing.messages.length === 0) && c.messages?.length > 0) {
                existing.messages = c.messages;
            }
        }
        res.json(Array.from(byOtherUser.values()));
    } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Get all messages between the two users in a conversation (merges any older item-split threads)
app.get('/api/conversations/:id/messages', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const conv = await prisma.conversation.findFirst({ where: { id, OR: [{ initiatorId: userId }, { recipientId: userId }] } });
        if (!conv) return res.status(403).json({ error: 'Not in this conversation' });

        const otherUserId = conv.initiatorId === userId ? conv.recipientId : conv.initiatorId;
        const siblingConvs = await prisma.conversation.findMany({
            where: {
                OR: [
                    { initiatorId: userId, recipientId: otherUserId },
                    { initiatorId: otherUserId, recipientId: userId }
                ]
            },
            select: { id: true }
        });
        const convIds = siblingConvs.map(c => c.id);

        await prisma.message.updateMany({ where: { conversationId: { in: convIds }, senderId: { not: userId }, read: false }, data: { read: true } });
        wsBroadcastToUser(otherUserId, { type: 'MESSAGES_READ', conversationId: id, readBy: userId });

        const messages = await prisma.message.findMany({
            where: { conversationId: { in: convIds } },
            orderBy: { createdAt: 'asc' },
            include: { sender: { select: { id: true, name: true } } }
        });
        res.json(messages);
    } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Send message via REST (fallback for when WS is unavailable)
app.post('/api/conversations/:id/messages', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const { content } = req.body;
        if (typeof content !== 'string' || !content.trim()) {
            return res.status(400).json({ error: 'Message content is required' });
        }
        const conv = await prisma.conversation.findFirst({ where: { id, OR: [{ initiatorId: userId }, { recipientId: userId }] } });
        if (!conv) return res.status(403).json({ error: 'Not in this conversation' });

        const message = await prisma.message.create({
            data: { content, conversationId: id, senderId: userId },
            include: { sender: { select: { id: true, name: true } } }
        });
        await prisma.conversation.update({ where: { id }, data: { updatedAt: new Date() } });

        const otherUserId = conv.initiatorId === userId ? conv.recipientId : conv.initiatorId;
        const senderName = message.sender?.name || 'Someone';
        wsBroadcastToUser(otherUserId, {
            type: 'CHAT_MESSAGE',
            conversationId: id,
            messageId: message.id,
            content,
            senderId: userId,
            senderName,
            createdAt: message.createdAt,
            delivered: Boolean(wsClients.get(otherUserId)?.size),
            read: false,
        });
        await notifyUserAction({
            userId: otherUserId,
            title: `New message from ${senderName}`,
            message: summarizeChatMessageContent(content, 100),
            type: 'CHAT_MESSAGE',
            url: `/chat/${id}`,
            payload: { conversationId: id, senderId: userId, senderName },
        });

        res.json(message);
    } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Start server after all routes are registered
httpServer.listen(port, () => {
    console.log(`Server running at http://localhost:${port}`);
    console.log(`WebSocket server running at ws://localhost:${port}/ws`);
});

