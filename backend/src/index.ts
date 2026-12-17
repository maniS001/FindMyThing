// Backend v2.3 - WebRTC Signaling, In-App Chat, Push Notifications, AI Validation
import { GoogleGenerativeAI } from '@google/generative-ai';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import cors from 'cors';
import crypto from 'crypto';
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
import { filterAndSortNearbyPois, NearbyPoiCandidate, resolveGoogleGeocodeAddress, resolveOsmGeocodeAddress } from './placesHelper';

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

// Track last heartbeat/activity per socket to prune half-open offline sockets quickly
const wsLastSeenAt = new Map<WebSocket, number>();
const WS_STALE_TIMEOUT_MS = 45000;

// Track which conversation each open WebSocket is currently viewing (to suppress duplicate push alerts for the active chat)
const wsActiveChatMap = new Map<WebSocket, { userId: string; conversationId: string | null; otherUserId: string | null }>();

const hasActiveOnlineSocket = (userId: string): boolean => {
    const clients = wsClients.get(userId);
    if (!clients) return false;
    const now = Date.now();
    for (const client of clients) {
        if (client.readyState !== WebSocket.OPEN) continue;
        const lastSeen = wsLastSeenAt.get(client) || 0;
        if (now - lastSeen < WS_STALE_TIMEOUT_MS) {
            return true;
        }
    }
    return false;
};

setInterval(() => {
    const now = Date.now();
    for (const [userId, set] of wsClients.entries()) {
        for (const client of Array.from(set)) {
            const lastSeen = wsLastSeenAt.get(client) || 0;
            if (client.readyState !== WebSocket.OPEN || now - lastSeen > WS_STALE_TIMEOUT_MS) {
                set.delete(client);
                wsActiveChatMap.delete(client);
                wsLastSeenAt.delete(client);
                try { client.terminate(); } catch {}
            }
        }
        if (set.size === 0) {
            wsClients.delete(userId);
        }
    }
}, 20000);

const isUserActivelyViewingChat = (userId: string, conversationId?: string | null, senderId?: string | null): boolean => {
    const clients = wsClients.get(userId);
    if (!clients) return false;
    const now = Date.now();
    for (const client of clients) {
        if (client.readyState !== WebSocket.OPEN) continue;
        const lastSeen = wsLastSeenAt.get(client) || 0;
        if (now - lastSeen >= WS_STALE_TIMEOUT_MS) continue;
        const active = wsActiveChatMap.get(client);
        if (!active || !active.conversationId) continue;
        if (conversationId && active.conversationId === conversationId) return true;
        if (senderId && active.otherUserId && active.otherUserId === senderId) return true;
    }
    return false;
};

// In-memory ICE candidate buffer per conversation/call so offline receivers answering via push get ICE candidates
const pendingCallIceMap = new Map<string, Array<{ senderId: string; candidate: any }>>();

let cachedIceConfig: { expiresAt: number; iceServers: any[] } | null = null;

async function getIceServersConfig(): Promise<any[]> {
    const fallbackStun: any[] = [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
    ];

    if (cachedIceConfig && cachedIceConfig.expiresAt > Date.now()) {
        return cachedIceConfig.iceServers;
    }

    // 1. Metered REST API if configured
    const meteredApp = process.env.METERED_APP_NAME;
    const meteredKey = process.env.METERED_API_KEY;
    if (meteredApp && meteredKey) {
        try {
            const resp = await fetch(`https://${meteredApp}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredKey)}`);
            if (resp.ok) {
                const list = await resp.json();
                if (Array.isArray(list) && list.length > 0) {
                    const combined = [...fallbackStun, ...list];
                    cachedIceConfig = { iceServers: combined, expiresAt: Date.now() + 30 * 60 * 1000 };
                    return combined;
                }
            }
        } catch {}
    }

    // 2. Explicit static TURN_URLS / TURN_USERNAME / TURN_CREDENTIAL env vars
    if (process.env.TURN_URLS && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
        const urls = process.env.TURN_URLS.split(',').map(s => s.trim()).filter(Boolean);
        if (urls.length > 0) {
            const servers = [
                ...fallbackStun,
                {
                    urls,
                    username: process.env.TURN_USERNAME,
                    credential: process.env.TURN_CREDENTIAL,
                },
            ];
            cachedIceConfig = { iceServers: servers, expiresAt: Date.now() + 60 * 60 * 1000 };
            return servers;
        }
    }

    // 3. Time-limited HMAC TURN credentials (supports TURN_STATIC_SECRET or public OpenRelay staticauth)
    const secret = process.env.TURN_STATIC_SECRET || 'openrelayprojectsecret';
    const turnHost = process.env.TURN_STATIC_HOST || 'staticauth.openrelay.metered.ca';
    const ttlSeconds = 12 * 3600;
    const expiry = Math.floor(Date.now() / 1000) + ttlSeconds;
    const username = `${expiry}:findmything`;
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');

    const servers = [
        ...fallbackStun,
        { urls: `stun:${turnHost}:80` },
        { urls: `turn:${turnHost}:80`, username, credential },
        { urls: `turn:${turnHost}:80?transport=tcp`, username, credential },
        { urls: `turn:${turnHost}:443`, username, credential },
        { urls: `turn:${turnHost}:443?transport=tcp`, username, credential },
    ];
    cachedIceConfig = { iceServers: servers, expiresAt: Date.now() + 30 * 60 * 1000 };
    return servers;
}

async function ensureFounderTrackedItemForComplaint(founderUserId: string, complaint: any) {
    const existing = await prisma.item.findFirst({
        where: {
            userId: founderUserId,
            linkedComplaintId: complaint.id,
        },
        orderBy: { createdAt: 'desc' },
    });
    if (existing) return existing;

    return prisma.item.create({
        data: {
            name: String(complaint.name || 'Reported Match').trim(),
            category: String(complaint.category || 'Other').trim(),
            location: String(complaint.location || 'Not specified').trim(),
            date: new Date().toISOString().split('T')[0],
            description: `Tracked from founder call regarding lost item "${complaint.name}"`,
            imageUris: [],
            status: 'NOTIFIED',
            linkedComplaintId: complaint.id,
            latitude: complaint.latitude ?? null,
            longitude: complaint.longitude ?? null,
            userId: founderUserId,
        },
    });
}

async function getFounderStatsMap(founderIds: string[]): Promise<Map<string, { totalCalls: number; helpfulCount: number; notMatchCount: number; suspiciousCount: number }>> {
    const map = new Map<string, { totalCalls: number; helpfulCount: number; notMatchCount: number; suspiciousCount: number }>();
    const unique = Array.from(new Set(founderIds.filter(Boolean)));
    if (unique.length === 0) return map;

    const calls = await prisma.callRequest.findMany({
        where: {
            initiatorId: { in: unique },
            complaintId: { not: null },
        },
        select: { initiatorId: true, victimReaction: true, founderFeedback: true },
    });

    for (const id of unique) {
        map.set(id, { totalCalls: 0, helpfulCount: 0, notMatchCount: 0, suspiciousCount: 0 });
    }
    for (const c of calls) {
        const entry = map.get(c.initiatorId);
        if (!entry) continue;
        entry.totalCalls += 1;
        if (c.victimReaction === 'CONFIRMED_HELPFUL') entry.helpfulCount += 1;
        else if (c.victimReaction === 'NOT_MY_ITEM') entry.notMatchCount += 1;
        else if (c.victimReaction === 'SUSPICIOUS') entry.suspiciousCount += 1;
    }
    return map;
}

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
    wsLastSeenAt.set(ws, Date.now());

    ws.on('message', async (rawData) => {
        try {
            wsLastSeenAt.set(ws, Date.now());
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

                    // Mark previously undelivered messages for this user as delivered now that they are online
                    try {
                        const undelivered = await prisma.message.findMany({
                            where: {
                                delivered: false,
                                read: false,
                                senderId: { not: authenticatedUserId! },
                                conversation: {
                                    OR: [{ initiatorId: authenticatedUserId! }, { recipientId: authenticatedUserId! }],
                                },
                            },
                            select: { id: true, conversationId: true, senderId: true },
                        });
                        if (undelivered.length > 0) {
                            await prisma.message.updateMany({
                                where: { id: { in: undelivered.map(m => m.id) } },
                                data: { delivered: true },
                            });
                            for (const m of undelivered) {
                                wsBroadcastToUser(m.senderId, {
                                    type: 'MESSAGE_DELIVERED',
                                    conversationId: m.conversationId,
                                    messageId: m.id,
                                });
                            }
                        }
                    } catch (delivErr) {
                        console.warn('[WS] Failed to flush undelivered receipts:', delivErr);
                    }
                } catch {
                    ws.send(JSON.stringify({ type: 'ERROR', error: 'Invalid token' }));
                }
                return;
            }

            if (!authenticatedUserId) {
                ws.send(JSON.stringify({ type: 'ERROR', error: 'Not authenticated' }));
                return;
            }

            if (msg.type === 'ACTIVE_CHAT') {
                const activeConv = typeof msg.conversationId === 'string' && msg.conversationId.trim()
                    ? msg.conversationId.trim()
                    : null;
                const activeOther = typeof msg.targetUserId === 'string' && msg.targetUserId.trim()
                    ? msg.targetUserId.trim()
                    : null;
                if (activeConv) {
                    wsActiveChatMap.set(ws, {
                        userId: authenticatedUserId,
                        conversationId: activeConv,
                        otherUserId: activeOther,
                    });
                } else {
                    wsActiveChatMap.delete(ws);
                }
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
                const safety = await getUserSafetyStatus(authenticatedUserId!, otherUserId);
                if (safety.isEitherBlocked) {
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({
                            type: 'ERROR',
                            conversationId,
                            error: 'Cannot send messages because a user is blocked.',
                        }));
                    }
                    return;
                }
                const recipientMute = await getRecipientMutePrefs(otherUserId, authenticatedUserId!);
                const hasOpenSocket = hasActiveOnlineSocket(otherUserId);
                const clientTempId = typeof msg.clientTempId === 'string' ? msg.clientTempId : undefined;

                // Persist message to DB
                const message = await prisma.message.create({
                    data: { content, conversationId, senderId: authenticatedUserId!, delivered: hasOpenSocket }
                });
                // Update conversation timestamp
                await prisma.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });

                const recipient = await prisma.user.findUnique({ where: { id: otherUserId } });
                const visibleSenderName = getVisibleUserName(senderUser, recipient, 'User');

                const basePayload = {
                    type: 'CHAT_MESSAGE',
                    conversationId,
                    messageId: message.id,
                    content,
                    senderId: authenticatedUserId,
                    senderName: visibleSenderName,
                    createdAt: message.createdAt,
                    delivered: hasOpenSocket,
                    read: false
                };

                // Send to sender (with clientTempId and delivered status if recipient has active socket)
                ws.send(JSON.stringify({ ...basePayload, ...(clientTempId ? { clientTempId } : {}) }));
                // Send to receiver (flagged mutedChat when recipient muted this sender)
                wsBroadcastToUser(otherUserId, { ...basePayload, mutedChat: recipientMute.muteChat });

                const viewingThisChat = isUserActivelyViewingChat(otherUserId, conversationId, authenticatedUserId);
                if (!recipientMute.muteChat && !viewingThisChat) {
                    const notifPreview = summarizeChatMessageContent(content, 80);
                    const pushPreview = summarizeChatMessageContent(content, 100);

                    // Create persistent in-app notification in DB for recipient
                    try {
                        await prisma.notification.create({
                            data: {
                                userId: otherUserId,
                                title: `New message from ${visibleSenderName}`,
                                message: notifPreview,
                                type: 'CHAT_MESSAGE',
                                payload: JSON.stringify({
                                    conversationId,
                                    senderId: authenticatedUserId,
                                    senderName: visibleSenderName,
                                    url: `/chat/${conversationId}?otherName=${encodeURIComponent(visibleSenderName)}`
                                })
                            }
                        });
                    } catch (notifErr) {
                        console.error('[Chat notification error]', notifErr);
                    }

                    // Send Push Notification for mobile notification drawer
                    try {
                        if (recipient) {
                            await sendPushToUser(
                                recipient,
                                `New message from ${visibleSenderName}`,
                                pushPreview,
                                {
                                    url: `/chat/${conversationId}?otherName=${encodeURIComponent(visibleSenderName)}`,
                                    type: 'CHAT_MESSAGE',
                                    conversationId,
                                    senderId: authenticatedUserId,
                                    senderName: visibleSenderName,
                                    messageId: message.id,
                                },
                                { dedupeKey: `chat:${message.id}` }
                            );
                        }
                    } catch (pushErr) {
                        console.error('[Message push notification error]', pushErr);
                    }
                }

            } else if (type === 'MESSAGE_DELIVERED') {
                if (msg.messageId) {
                    await prisma.message.updateMany({
                        where: { id: String(msg.messageId), conversationId, delivered: false },
                        data: { delivered: true },
                    }).catch(() => {});
                }
                wsBroadcastToUser(otherUserId, {
                    type: 'MESSAGE_DELIVERED',
                    conversationId,
                    messageId: msg.messageId
                });

            } else if (type === 'MESSAGE_READ') {
                await prisma.message.updateMany({
                    where: { conversationId, senderId: otherUserId, OR: [{ read: false }, { delivered: false }] },
                    data: { delivered: true, read: true }
                });
                wsBroadcastToUser(otherUserId, {
                    type: 'MESSAGES_READ',
                    conversationId,
                    readBy: authenticatedUserId
                });

            } else if (type === 'CALL_OFFER') {
                const safety = await getUserSafetyStatus(authenticatedUserId!, otherUserId);
                if (safety.isEitherBlocked) {
                    if (ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({
                            type: 'CALL_REJECTED',
                            conversationId,
                            reason: 'blocked',
                        }));
                    }
                    return;
                }
                const recipientMute = await getRecipientMutePrefs(otherUserId, authenticatedUserId!);

                // End any previous pending calls for this conversation so re-calls work seamlessly
                await prisma.callRequest.updateMany({
                    where: { conversationId, status: 'PENDING' },
                    data: { status: 'ENDED', endedAt: new Date() }
                });
                pendingCallIceMap.delete(conversationId);

                // Resolve complaint & track item if founder is calling a lost-item owner
                const requestedComplaintId = typeof msg.complaintId === 'string' && msg.complaintId.trim()
                    ? msg.complaintId.trim()
                    : (conversation.complaintId || null);

                let trackedComplaint: any = null;
                let linkedItem: any = null;
                let callRole = 'DIRECT';

                if (requestedComplaintId) {
                    trackedComplaint = await prisma.complaint.findUnique({ where: { id: requestedComplaintId } });
                    if (trackedComplaint) {
                        if (conversation.complaintId !== trackedComplaint.id) {
                            await prisma.conversation.update({
                                where: { id: conversationId },
                                data: { complaintId: trackedComplaint.id },
                            }).catch(() => {});
                        }
                        if (trackedComplaint.userId && trackedComplaint.userId !== authenticatedUserId) {
                            callRole = 'FOUNDER_TO_VICTIM';
                            linkedItem = await ensureFounderTrackedItemForComplaint(authenticatedUserId!, trackedComplaint);
                        } else if (trackedComplaint.userId === authenticatedUserId) {
                            callRole = 'VICTIM_TO_FOUNDER';
                        }
                    }
                }

                // Create a call record storing the WebRTC offer SDP for offline/closed notification answer
                const callReq = await prisma.callRequest.create({
                    data: {
                        conversationId,
                        initiatorId: authenticatedUserId!,
                        recipientId: otherUserId,
                        status: 'PENDING',
                        sdp: sdp ? JSON.stringify(sdp) : null,
                        iceCandidates: '[]',
                        complaintId: trackedComplaint ? trackedComplaint.id : null,
                        linkedItemId: linkedItem ? linkedItem.id : null,
                    }
                });

                const recipientUserForCall = await prisma.user.findUnique({ where: { id: otherUserId } });
                const callerName = getVisibleUserName(senderUser, recipientUserForCall, 'User');

                // Track 60-second unanswered call auto-timeout cleanly on server
                const currentCallReqId = callReq.id;
                const currentRecipientId = otherUserId;
                const currentCallerId = authenticatedUserId!;
                setTimeout(async () => {
                    try {
                        const latest = await prisma.callRequest.findUnique({ where: { id: currentCallReqId } });
                        if (latest && latest.status === 'PENDING') {
                            pendingCallIceMap.delete(conversationId);
                            await prisma.callRequest.update({
                                where: { id: currentCallReqId },
                                data: { status: 'MISSED', endedAt: new Date() },
                            });
                            wsBroadcastToUser(currentCallerId, { type: 'CALL_ENDED', conversationId, callRequestId: currentCallReqId, reason: 'timeout' });
                            wsBroadcastToUser(currentRecipientId, { type: 'CALL_ENDED', conversationId, callRequestId: currentCallReqId, reason: 'timeout' });

                            const latestMute = await getRecipientMutePrefs(currentRecipientId, currentCallerId);
                            if (!latestMute.muteCalls) {
                                await prisma.notification.create({
                                    data: {
                                        userId: currentRecipientId,
                                        title: `Missed call from ${callerName}`,
                                        message: `You missed a call from ${callerName}. Tap to chat or call back.`,
                                        type: 'MISSED_CALL',
                                        payload: JSON.stringify({
                                            conversationId,
                                            senderId: currentCallerId,
                                            senderName: callerName,
                                            callRequestId: currentCallReqId,
                                            missedAlerted: false,
                                            url: '/calls',
                                        }),
                                    },
                                }).catch(() => {});

                                const recipientUser = await prisma.user.findUnique({ where: { id: currentRecipientId } });
                                if (recipientUser) {
                                    await sendPushToUser(recipientUser, 'Call missed', 'Call missed', {
                                        type: 'CALL_CANCELLED',
                                        conversationId,
                                        callRequestId: currentCallReqId,
                                    }, { silentDataOnly: true });

                                    await sendPushToUser(
                                        recipientUser,
                                        `Missed call from ${callerName}`,
                                        `You missed a call from ${callerName}. Tap to chat or call back.`,
                                        {
                                            type: 'MISSED_CALL',
                                            conversationId,
                                            senderId: currentCallerId,
                                            senderName: callerName,
                                            callRequestId: currentCallReqId,
                                            url: '/calls',
                                        },
                                        { channelId: 'alerts_v3' }
                                    );
                                }
                            }
                        }
                    } catch {}
                }, 60000);

                // Broadcast to all active sockets of the recipient (mutedCall silences in-app incoming ring/popup)
                wsBroadcastToUser(otherUserId, {
                    type: 'CALL_INCOMING',
                    conversationId,
                    callRequestId: callReq.id,
                    sdp,
                    senderName: callerName,
                    senderId: authenticatedUserId,
                    mutedCall: recipientMute.muteCalls,
                    complaintId: trackedComplaint?.id || undefined,
                    complaintName: trackedComplaint?.name || undefined,
                    linkedItemId: linkedItem?.id || undefined,
                    callRole,
                });
                if (ws.readyState === WebSocket.OPEN) {
                    try {
                        ws.send(JSON.stringify({
                            type: 'CALL_OFFER_ACK',
                            conversationId,
                            callRequestId: callReq.id,
                            complaintId: trackedComplaint?.id || undefined,
                            complaintName: trackedComplaint?.name || undefined,
                            linkedItemId: linkedItem?.id || undefined,
                            callRole,
                        }));
                    } catch {}
                }

                if (!recipientMute.muteCalls) {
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
                                    const latestMute = await getRecipientMutePrefs(otherUserId, authenticatedUserId!);
                                    if (latest && latest.status === 'PENDING' && !latestMute.muteCalls) {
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
                    if (list.length < 80) {
                        list.push({ senderId: authenticatedUserId!, candidate });
                        pendingCallIceMap.set(conversationId, list);
                    }
                }
                wsBroadcastToUser(otherUserId, { type: 'ICE_CANDIDATE', conversationId, candidate, senderId: authenticatedUserId });

            } else if (type === 'CALL_ENDED') {
                pendingCallIceMap.delete(conversationId);
                const pendingCalls = await prisma.callRequest.findMany({
                    where: { conversationId, status: 'PENDING' },
                    include: { initiator: { select: VISIBLE_USER_SELECT } },
                });
                const peerUser = await prisma.user.findUnique({ where: { id: otherUserId } });
                if (pendingCalls.length > 0) {
                    await prisma.callRequest.updateMany({
                        where: { conversationId, status: 'PENDING' },
                        data: { status: 'MISSED', endedAt: new Date() },
                    });
                    for (const mc of pendingCalls) {
                        const mcMute = await getRecipientMutePrefs(mc.recipientId, mc.initiatorId);
                        if (mcMute.muteCalls) continue;
                        const recUser = mc.recipientId === otherUserId
                            ? peerUser
                            : await prisma.user.findUnique({ where: { id: mc.recipientId }, select: { id: true, knownContactHashes: true } });
                        const cName = getVisibleUserName(mc.initiator, recUser, 'User');
                        await prisma.notification.create({
                            data: {
                                userId: mc.recipientId,
                                title: `Missed call from ${cName}`,
                                message: `You missed a call from ${cName}. Tap to chat or call back.`,
                                type: 'MISSED_CALL',
                                payload: JSON.stringify({
                                    conversationId,
                                    senderId: mc.initiatorId,
                                    senderName: cName,
                                    callRequestId: mc.id,
                                    missedAlerted: false,
                                    url: '/calls',
                                }),
                            },
                        }).catch(() => {});
                    }
                }
                await prisma.callRequest.updateMany({ where: { conversationId, status: 'ACCEPTED' }, data: { status: 'ENDED', endedAt: new Date() } });
                wsBroadcastToUser(otherUserId, { type: 'CALL_ENDED', conversationId });
                try {
                    const peerMute = await getRecipientMutePrefs(otherUserId, authenticatedUserId!);
                    if (peerUser && !peerMute.muteCalls) {
                        await sendPushToUser(peerUser, 'Call ended', 'Call ended', {
                            type: 'CALL_CANCELLED',
                            conversationId,
                            callRequestId: pendingCalls[0]?.id,
                        }, { silentDataOnly: true });
                        if (pendingCalls.length > 0) {
                            const latestMissed = pendingCalls[0];
                            if (latestMissed.recipientId === otherUserId) {
                                const cName = getVisibleUserName(latestMissed.initiator, peerUser, 'User');
                                await sendPushToUser(
                                    peerUser,
                                    `Missed call from ${cName}`,
                                    `You missed a call from ${cName}. Tap to chat or call back.`,
                                    {
                                        type: 'MISSED_CALL',
                                        conversationId,
                                        senderId: latestMissed.initiatorId,
                                        senderName: cName,
                                        callRequestId: latestMissed.id,
                                        url: '/calls',
                                    },
                                    { channelId: 'alerts_v3' }
                                );
                            }
                        }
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
        wsActiveChatMap.delete(ws);
        wsLastSeenAt.delete(ws);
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

// Public Google Play Console Account & Data Deletion Policy Page (zero-JS static HTML)
app.get('/delete-account', (_req, res) => {
    res.status(200).type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>FindMyThing – Account &amp; Data Deletion</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 24px 16px; line-height: 1.6; }
    .container { max-width: 720px; margin: 0 auto; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 20px 24px; margin-bottom: 16px; }
    h1 { margin: 0 0 8px; font-size: 24px; color: #fff; }
    h2 { margin: 0 0 10px; font-size: 18px; color: #e2e8f0; }
    p, li { color: #cbd5e1; font-size: 15px; }
    ol, ul { padding-left: 20px; margin: 8px 0 0; }
    li { margin-bottom: 6px; }
    .badge { display: inline-block; background: rgba(239, 68, 68, 0.16); color: #f87171; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; margin-bottom: 10px; }
    a { color: #60a5fa; }
  </style>
</head>
<body>
  <main class="container">
    <section class="card">
      <div class="badge">FindMyThing</div>
      <h1>Account &amp; Data Deletion</h1>
      <p>You can permanently delete your <strong>FindMyThing</strong> account and all associated personal data directly inside the app or via the web app.</p>
    </section>
    <section class="card">
      <h2>Steps to Delete Your Account</h2>
      <ol>
        <li>Open the <strong>FindMyThing</strong> Android app or go to <a href="https://findmything.in">findmything.in</a> and sign in with your phone number.</li>
        <li>Tap the menu icon (&#9776;) and open <strong>Settings</strong>.</li>
        <li>Scroll to <strong>Account Security</strong> and select <strong>Delete Account</strong>.</li>
        <li>Confirm <strong>Delete</strong> in the dialog. Your account is deleted immediately and you are signed out.</li>
      </ol>
    </section>
    <section class="card">
      <h2>Data Deleted Immediately</h2>
      <ul>
        <li>User profile information (name, phone number, saved location, and push tokens)</li>
        <li>Lost item complaints and found item reports submitted by your account</li>
        <li>Uploaded item photos and verification questions/answers</li>
        <li>Chat conversations, messages, call history, and notifications</li>
        <li>Community memberships, communities created by you, and organization admin records</li>
      </ul>
    </section>
    <section class="card">
      <h2>Data Retained &amp; Retention Period</h2>
      <ul>
        <li><strong>Personal &amp; account data:</strong> 0 days retained after confirmation (immediately purged from active databases).</li>
        <li><strong>Server &amp; security logs:</strong> Transient diagnostic logs expire automatically within up to 30 days and contain no recoverable account profiles.</li>
      </ul>
    </section>
  </main>
</body>
</html>`);
});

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

function generatePublicId(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = 'FMT-';
    for (let i = 0; i < 6; i++) {
        out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
}

async function ensureUserPublicId(user: any): Promise<string> {
    if (user?.publicId) return String(user.publicId);
    for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = generatePublicId();
        try {
            const updated = await prisma.user.update({
                where: { id: user.id },
                data: { publicId: candidate },
                select: { publicId: true },
            });
            if (updated.publicId) return updated.publicId;
        } catch {}
    }
    return `FMT-${String(user?.id || '').replace(/-/g, '').slice(0, 6).toUpperCase()}`;
}

const VISIBLE_USER_SELECT = {
    id: true,
    name: true,
    phone: true,
    publicId: true,
    showNameToOthers: true,
} as const;

interface NameViewerContext {
    id?: string | null;
    knownContactHashes?: string[] | Set<string> | null;
}

function hashPhoneVariant(digits: string): string {
    return crypto.createHash('sha256').update(`findmything_contact:${digits}`).digest('hex');
}

function getPhoneHashCandidates(phone?: string | null): string[] {
    if (!phone || typeof phone !== 'string') return [];
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7) return [];
    const candidates = [hashPhoneVariant(digits)];
    if (digits.length >= 10) {
        const last10 = digits.slice(-10);
        if (last10 !== digits) {
            candidates.push(hashPhoneVariant(last10));
        }
    }
    return candidates;
}

function hasMatchingContactHash(
    targetPhone?: string | null,
    viewerKnownHashes?: string[] | Set<string> | null
): boolean {
    if (!targetPhone || !viewerKnownHashes) return false;
    const hashSet = viewerKnownHashes instanceof Set
        ? viewerKnownHashes
        : new Set(viewerKnownHashes);
    if (hashSet.size === 0) return false;
    return getPhoneHashCandidates(targetPhone).some((h) => hashSet.has(h));
}

async function getViewerContext(userId?: string | null): Promise<NameViewerContext | null> {
    if (!userId) return null;
    const viewer = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, knownContactHashes: true },
    });
    return viewer || { id: userId, knownContactHashes: [] };
}

function getVisibleUserName(
    user: { id?: string; name?: string | null; phone?: string | null; publicId?: string | null; showNameToOthers?: boolean | null } | null | undefined,
    viewerOrFallback: NameViewerContext | string | null | undefined = 'User',
    maybeFallback = 'User'
): string {
    const viewer = typeof viewerOrFallback === 'object' && viewerOrFallback !== null ? viewerOrFallback : null;
    const fallback = typeof viewerOrFallback === 'string' ? viewerOrFallback : maybeFallback;
    if (!user) return fallback;
    if (viewer?.id && user.id && viewer.id === user.id) {
        return user.name || user.publicId || fallback;
    }
    if (user.showNameToOthers === true || hasMatchingContactHash(user.phone, viewer?.knownContactHashes)) {
        return user.name || user.publicId || fallback;
    }
    if (user.publicId) return user.publicId;
    if (user.id) return `FMT-${String(user.id).replace(/-/g, '').slice(0, 6).toUpperCase()}`;
    return fallback;
}

async function getUserSafetyStatus(meId: string, otherId: string) {
    const [blocks, mute] = await Promise.all([
        prisma.blockedUser.findMany({
            where: {
                OR: [
                    { blockerId: meId, blockedId: otherId },
                    { blockerId: otherId, blockedId: meId },
                ],
            },
        }),
        prisma.userMute.findUnique({
            where: { muterId_mutedUserId: { muterId: meId, mutedUserId: otherId } },
        }),
    ]);
    const isBlockedByMe = blocks.some(b => b.blockerId === meId && b.blockedId === otherId);
    const hasBlockedMe = blocks.some(b => b.blockerId === otherId && b.blockedId === meId);
    return {
        isBlockedByMe,
        hasBlockedMe,
        isEitherBlocked: isBlockedByMe || hasBlockedMe,
        muteChat: Boolean(mute?.muteChat),
        muteCalls: Boolean(mute?.muteCalls),
    };
}

async function getRecipientMutePrefs(recipientId: string, senderId: string) {
    const mute = await prisma.userMute.findUnique({
        where: { muterId_mutedUserId: { muterId: recipientId, mutedUserId: senderId } },
    });
    return {
        muteChat: Boolean(mute?.muteChat),
        muteCalls: Boolean(mute?.muteCalls),
    };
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
    dedupeKey?: string;
}

async function detachPushTokensFromOtherUsers(currentUserId: string, expoToken?: string, fcmToken?: string) {
    try {
        const filters: any[] = [];
        if (expoToken && isValidExpoPushToken(expoToken)) {
            filters.push({ pushToken: expoToken });
            filters.push({ pushTokens: { has: expoToken } });
            if (fcmToken) {
                filters.push({ pushTokens: { has: `${expoToken}::fcm:${fcmToken}` } });
            }
        }
        if (fcmToken) {
            filters.push({ pushTokens: { has: `fcm:${fcmToken}` } });
        }
        if (filters.length === 0) return;

        const others = await prisma.user.findMany({
            where: {
                id: { not: currentUserId },
                OR: filters,
            },
            select: { id: true, pushToken: true, pushTokens: true },
        });
        for (const other of others) {
            const nextTokens = (other.pushTokens || []).filter((entry: string) => {
                const parsed = splitStoredToken(entry);
                if (expoToken && parsed.expoToken === expoToken) return false;
                if (fcmToken && parsed.fcmToken === fcmToken) return false;
                return true;
            });
            const nextPrimary = expoToken && other.pushToken === expoToken ? null : other.pushToken;
            await prisma.user.update({
                where: { id: other.id },
                data: { pushToken: nextPrimary, pushTokens: nextTokens },
            }).catch(() => {});
        }
    } catch {}
}

async function pruneDeadFcmTokenFromUser(userId: string | undefined, deadFcmToken: string) {
    if (!userId || !deadFcmToken) return;
    try {
        const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, pushTokens: true } });
        if (!u) return;
        const filtered = (u.pushTokens || []).filter((entry: string) => splitStoredToken(entry).fcmToken !== deadFcmToken);
        if (filtered.length !== (u.pushTokens || []).length) {
            await prisma.user.update({ where: { id: userId }, data: { pushTokens: filtered } }).catch(() => {});
        }
    } catch {}
}

async function sendDirectFcmNotification(fcmToken: string, title: string, body: string, data?: any, options?: PushOptions, ownerUserId?: string): Promise<boolean> {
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
        if (options?.dedupeKey || data?.dedupeKey) {
            safeData.dedupeKey = String(options?.dedupeKey || data?.dedupeKey);
        }
        if (data?.conversationId) safeData.conversationId = String(data.conversationId);
        if (data?.callRequestId) safeData.callRequestId = String(data.callRequestId);
        if (data?.senderName) safeData.senderName = String(data.senderName);
        if (data?.senderId) safeData.senderId = String(data.senderId);

        const androidConfig: any = {
            priority: 'high',
            ttl: data?.type === 'INCOMING_CALL' ? 45 * 1000 : data?.type === 'CALL_CANCELLED' ? 10 * 1000 : 2419200 * 1000,
            directBootOk: true,
        };
        if (data?.type === 'MISSED_CALL' && data?.callRequestId) {
            androidConfig.collapseKey = `missed_${String(data.callRequestId)}`;
        }

        await getMessaging().send({
            token: fcmToken,
            data: safeData,
            android: androidConfig,
        });
        console.log(`[FCM] Direct push sent "${safeData.findmythingType || title}" to ${fcmToken.substring(0, 18)}...`);
        return true;
    } catch (err: any) {
        const code = String(err?.code || '');
        if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
            await pruneDeadFcmTokenFromUser(ownerUserId, fcmToken);
        }
        console.warn(`[FCM] Direct push failed (${code || err?.message}), will fallback to Expo if available`);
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

    const dedupedTargets: Array<{ expoToken?: string; fcmToken?: string }> = [];
    const seenFcm = new Set<string>();
    const seenExpo = new Set<string>();
    for (const entry of rawEntries) {
        const parsed = splitStoredToken(entry);
        if (!parsed.fcmToken && !parsed.expoToken) continue;
        if (parsed.fcmToken && seenFcm.has(parsed.fcmToken)) continue;
        if (parsed.expoToken && seenExpo.has(parsed.expoToken)) {
            if (!parsed.fcmToken) continue;
        }
        if (parsed.fcmToken) seenFcm.add(parsed.fcmToken);
        if (parsed.expoToken) seenExpo.add(parsed.expoToken);
        dedupedTargets.push(parsed);
    }

    await Promise.allSettled(
        dedupedTargets.map(async ({ expoToken, fcmToken }) => {
            if (fcmToken) {
                const ok = await sendDirectFcmNotification(fcmToken, title, body, data, options, user.id);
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
    let createdNotifId: string | undefined;
    try {
        const created = await prisma.notification.create({
            data: {
                userId,
                title,
                message,
                type,
                payload: JSON.stringify({ url, ...(payload || {}) }),
            },
        });
        createdNotifId = created.id;
    } catch (e) {
        console.error('[Notify DB error]', e);
    }

    wsBroadcastToUser(userId, {
        type: 'NEW_NOTIFICATION',
        title,
        message,
        url,
        notificationType: type,
        ...(createdNotifId ? { notificationId: createdNotifId } : {}),
    });

    try {
        const target = userObj || (await prisma.user.findUnique({ where: { id: userId } }));
        if (target) {
            const dedupeKey = createdNotifId
                ? `notif:${createdNotifId}`
                : `${type}:${userId}:${url}`;
            await sendPushToUser(
                target,
                title,
                message,
                { url, type, ...(payload || {}), ...(createdNotifId ? { notificationId: createdNotifId } : {}) },
                { dedupeKey }
            );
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

app.post('/api/ai/validate-complaint', authenticateToken, async (req, res) => {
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
app.post('/api/ai/validate-founder-report', authenticateToken, async (req, res) => {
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
4. Security questions MUST be strong, specific, and hard to guess:
   - REJECT generic/obvious questions answerable from the Item Name or Category alone (e.g. "What is the item?", "What color is it?" if already mentioned, or Yes/No questions).
   - Require questions about hidden ownership details only the real owner would know (serial/IMEI tail digits, unique scratches/stickers, inside pocket contents, lock screen wallpaper, custom engraving, etc.).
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
app.post('/api/ai/validate-description', authenticateToken, async (req, res) => {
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
app.post('/api/ai/generate-description', authenticateToken, async (req, res) => {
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

// 2c. Suggest strong anti-scam security questions for founder reports
app.post('/api/ai/suggest-questions', authenticateToken, async (req, res) => {
    const { name, category, description } = req.body || {};
    if (!name || typeof name !== 'string') {
        return res.status(400).json({ error: 'Item name is required' });
    }

    const prompt = `You are an anti-fraud security advisor for a lost & found app.
Suggest 3 strong, specific secret verification questions that a founder can ask a claimant to prove true ownership of the item below.

Item details:
- Name: "${name}"
- Category: "${category || 'Other'}"
- Founder's Note: "${description || ''}"

STRICT ANTI-FRAUD RULES:
1. NEVER ask questions whose answer is already visible in the Name, Category, or generic appearance.
2. Focus ONLY on non-obvious details a stranger or scammer cannot guess (e.g., exact contents inside, minor scratches/dents and exact side, personalized engraving/name/sticker, custom wallpaper, last 4 digits of serial/IMEI, exact accessories included).
3. Avoid yes/no questions — require concrete recall.
4. Keep each question concise and clear.

Respond ONLY with JSON:
{
  "questions": ["Question 1?", "Question 2?", "Question 3?"]
}`;

    try {
        let text = await callGemini(prompt);
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        if (jsonMatch) text = jsonMatch[0];
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed?.questions) && parsed.questions.length > 0) {
            return res.json({ questions: parsed.questions.slice(0, 3) });
        }
    } catch (err: any) {
        console.warn('AI suggest-questions fallback:', err?.message);
    }

    res.json({
        questions: [
            `What unique scratch, sticker, engraving, or hidden mark is on this ${name}?`,
            `What specific item, accessory, or note was attached to or inside the ${name}?`,
            `What exact sub-model, custom wallpaper/case, or identifying serial detail matches your ${name}?`,
        ],
    });
});
app.post('/api/ai/validate-answers', authenticateToken, async (req, res) => {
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

If the answers are completely wrong, vague one-word guesses, or clearly fishing, respond with status "wrong".
If the answers are logically correct or close (semantic match), respond with status "semantic" AND generate 2 STRONG follow-up verification questions.
CRITICAL ANTI-SCAM RULES FOR FOLLOW-UP QUESTIONS:
1. NEVER ask trivial or yes/no questions, or anything already revealed in the Item Name/Category (e.g., for "Black Leather Wallet", never ask "What material is it?" or "What color is it?").
2. Require multi-detail recall of hidden/non-obvious ownership proof: exact inside contents/cards/documents/items, minor scratches/tears/sticker locations, custom engraving/handwritten name, wallpaper/case details, exact sub-model or serial/tail characters, or unique accompanying accessory.
3. Ask open-ended concrete questions so a lucky guesser cannot pass with "yes", "normal", or common defaults.
4. Frame each question so only the genuine owner who previously possessed the item can answer accurately.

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

    if (q.includes('track') || q.includes('complaint') || q.includes('status') || q.includes('my lost') || q.includes('edit report')) {
        return `📋 How to Track & Manage Your Filed Complaints in FindMyThing:
1. Open Account Details: Tap the Profile icon in the top-right header (or tap the Hamburger Menu ≡ → "Account Details").
2. Scroll to "My Complaints": Switch between the "Active" tab (Open / Notified complaints) and the "Closed" tab.
3. On each complaint card you can:
   - Tap "Leads" to review matching found items, verify security questions, or Message / Call the founder.
   - Tap "Edit Report" to change details, Date & Time Lost, Location, or Who to Notify.
   - Tap "Close" / "Mark Resolved" once recovered, or "Raise Again" if still looking.
4. Check Notifications (Bell icon 🔔): Shows smart matches, founder claim alerts, messages, and missed calls.`;
    }

    if (q.includes('menu') || q.includes('community') || q.includes('communities') || q.includes('organization') || q.includes('call history')) {
        return `🧭 FindMyThing App Navigation Guide:
- Home Screen: Two cards — "I Lost Something" (search/auto-file lost items) and "I Found Something" (view complaints near you or tap "Report New Item").
- Top Bar: Profile icon (Account Details), Bell icon (Notifications), and ≡ Hamburger Menu.
- Hamburger Menu (≡) items in order: Account Details, Settings, Messages, Call History, Communities, Organizations, App Manual, Help & Support.`;
    }

    if (q.includes('wallet') || q.includes('purse') || q.includes('card') || q.includes('atm') || q.includes('credit') || q.includes('debit')) {
        return `🚨 Immediate Steps for Lost Wallet/Cards:
1. Block All Cards Immediately: Open your bank mobile apps or call customer care to block debit/credit cards right now.
2. File a Lost Report (NCR): Lodge a lost report on your local police portal for ID cards (PAN, Aadhaar, Driving License).
3. Search / File in FindMyThing: Tap "I Lost Something" on Home -> select "Wallet / Purse", choose location using "Use my current location" or "Select on Map", enter Date & Time Lost, and describe outer markings without revealing card numbers.
4. Track Updates: Watch Notifications (Bell 🔔) or Account Details → My Complaints.`;
    }

    if (q.includes('phone') || q.includes('mobile') || q.includes('iphone') || q.includes('android')) {
        return `🚨 Immediate Steps for Lost Mobile Phone:
1. Track / Mark as Lost: Android (google.com/android/find) or iPhone (icloud.com/find Lost Mode).
2. Block SIM Card: Contact your mobile carrier to prevent OTP interception.
3. Block IMEI on CEIR: Visit ceir.gov.in to block your IMEI across Indian networks.
4. Report in FindMyThing: Tap "I Lost Something" -> pin your GPS or Map location, add Date & Time Lost, and describe model/case details (never share lock passcodes).`;
    }

    if (q.includes('verify') || q.includes('ownership') || q.includes('proof') || q.includes('claim')) {
        return `🛡️ How Ownership Verification Works:
1. Secret Security Questions: Finders hide photos when reporting via "I Found Something" -> "Report New Item" and set secret questions about hidden details.
2. AI Answer Verification: Claimants answer the secret questions (with AI follow-up questions if needed) before founder contact, In-App Chat, or In-App Call is unlocked.
3. Recovery Confirmation: After collecting your item, tap "Yes, I got it!" and close your related complaint.`;
    }

    if (q.includes('call') || q.includes('audio') || q.includes('mic') || q.includes('hear')) {
        return `📞 Voice Calls & Call History Guide:
1. Allow Microphone permission in your phone/browser settings.
2. Ring Timeout: Unanswered outgoing calls stop automatically after 60 seconds and log a Missed Call.
3. Call History: Open ≡ Menu -> "Call History" to see past calls and tap Call Back or Message.
4. Also available directly on Notifications for chat and missed call alerts.`;
    }

    if (q.includes('money') || q.includes('ransom') || q.includes('charge') || q.includes('fee') || q.includes('pay') || q.includes('scam') || q.includes('fraud')) {
        return `⚠️ CRITICAL SAFETY ALERT — Beware of Scams:
1. NEVER SEND ADVANCE MONEY: Fraudsters ask for courier fees or advance deposits before returning items.
2. Meet only in safe, bright public spots or police desks, and confirm item details in person first.`;
    }

    if (q.includes('message') || q.includes('chat') || q.includes('tick')) {
        return `💬 In-App Chat Guide:
- Delivery Ticks: Single Tick (✓) = Sent, Double Grey Ticks (✓✓) = Delivered, Double Blue Ticks (✓✓) = Read.
- Delete: Long-press any message inside a chat (or any conversation in ≡ Menu -> Messages) to delete it.
- Share Media/Location: Use the '+' button in chat to send a photo or GPS location pin.`;
    }

    return `👋 I am FindBot, your FindMyThing assistant!
Here is how our app works:
- "I Lost Something" (Home): Search found items; if none match, your complaint is automatically filed. Track it anytime in Account Details -> My Complaints (Active / Closed).
- "I Found Something" (Home): Browse nearby complaints (with "See on Map") or tap "Report New Item".
- Header & ≡ Menu: Profile (Account Details), Bell (Notifications), Account Details, Settings, Messages, Call History, Communities, Organizations, App Manual, and Help & Support.`;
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

        // Skip Gemini AI calls for unauthenticated/logged-out users to prevent bot cost abuse
        let isAuthenticated = false;
        const authHeader = req.headers['authorization'];
        if (authHeader) {
            const token = authHeader.split(' ')[1];
            if (token) {
                try {
                    const decoded = jwt.verify(token, JWT_SECRET) as any;
                    if (decoded?.id) isAuthenticated = true;
                } catch {}
            }
        }
        if (!isAuthenticated) {
            return res.json({ reply: getFallbackSupportResponse(message) });
        }

        const prompt = `You are "FindBot", the official AI Support & Safety Assistant for the "FindMyThing" app.
You MUST answer ONLY using the exact screens, tabs, buttons, and workflows listed below. NEVER guess or invent fake screen names, tabs, or features (for example, there is NO "Active Complaints" menu, NO "QR Handover Scanner" button unless specifically described below, and NO "Support Ticket" tab).

EXACT FINDMYTHING APP SCREENS & WORKFLOWS:
1. Home Screen (/):
   - Two main cards: "I Lost Something" and "I Found Something".
2. "I Lost Something" (Victim Flow):
   - Search screen (/victim/search): Enter Item Name, Category, Location (STRICTLY picked via "Use my current location" GPS or "Select on Map" — manual address typing is disabled), "When did you lose it?" Date, "Time Lost (Optional)", Description (supports "✨ Auto-Generate"), optional Contact Phone (with privacy toggle), Photos (up to 3), Cash Reward, and "Who to Notify" (Nearby 1–10 km radius, Community, or Organization).
   - Search Results (/victim/results): Displays matching found items (images hidden until verified). If 0 items match, a Lost Complaint is automatically filed; otherwise users can tap an item to claim or tap "File a Complaint".
   - Verification & Claim (/victim/claim/[id] or from Notifications): Answer secret security questions set by the founder (validated by AI; close answers trigger AI follow-up questions). On success, reveals founder's Chat / In-App Call / Direct Call (if exposed), and lets victim confirm recovery ("Yes, I got it!") and close their related complaint.
3. "I Found Something" (Founder Flow):
   - Lost Complaints Board (/founder/complaints): Filter by Nearby radius (All, 1, 2, 5, 10 km), Community, or Organization, or search. Tap any complaint card to open Details (/founder/complaint-detail), which includes "See on Map" (opens the exact pinned GPS coordinates), Message, In-App Call, or Direct Call.
   - Report Found Item ("Report New Item" button -> /founder/report): Enter item details, location via GPS/Map, upload hidden photos, and set strong Secret Questions + Answers (supports "✨ Suggest Strong Questions").
4. Profile & My Complaints (Account Details -> /account):
   - Access via the Profile icon in the top header OR Hamburger Menu (≡) -> "Account Details".
   - Shows stats ("Items Reported", "Complaints Filed"), "Network" cards ("Organizations", "Communities"), and **"My Complaints"** with two tabs: **"Active"** (OPEN / NOTIFIED) and **"Closed"** (CLOSED / RESOLVED).
   - On Active complaints: tap "Leads" to see matched found items, "Verify & Claim", "Edit Report" (/victim/edit-complaint), or "Close". On Closed complaints: tap "Mark Resolved" (with star rating & comment) or "Raise Again".
   - Also lists **"Reported Items"** grouped into "My Found Items (Open)", "Notified Matches", "Closed by Victim", and "Resolved Items".
5. Top Header & Hamburger Menu (≡):
   - Top header icons: Back arrow, "FindMyThing" logo (returns to Home), Profile icon (Account Details), Bell icon (Notifications), and Hamburger Menu (≡).
   - Hamburger Menu (≡) options in exact order:
     1. Account Details (/account)
     2. Settings (/settings — Light/Dark theme, App Manual, Privacy, Terms, Delete Account)
     3. Messages (/chat — Inbox; long-press a chat to delete)
     4. Call History (/calls — Past incoming/outgoing/missed calls with Call Back & Message buttons)
     5. Communities (/account/communities — My Communities, Join/Search, Join Requests tab with live updates, Invite Links)
     6. Organizations (/account/organizations — Organizations & attached communities)
     7. App Manual (/manual)
     8. Help & Support (/help — FindBot AI chat persisted locally for 24 hours)
6. Notifications (Bell icon 🔔 -> /notifications):
   - Shows Match Alerts, Claim Requests, Item Claimed/Recovered, Chat Messages (with Chat & Call Back buttons), Incoming/Missed Calls (with Chat & Call Back buttons), Community Join Requests, and Area Alerts.
7. Chat & In-App Voice Calls:
   - Chat (/chat/[conversationId]): Supports text, Camera/Gallery photo, and GPS Location pin ('+' button). Long-press any message to delete it. Ticks: Single = Sent, Double Grey = Delivered, Double Blue = Read.
   - Voice Calls (/call/[conversationId]): Encrypted WebRTC audio with Mute & Speaker controls; unanswered outgoing calls automatically end after 60 seconds and record as Missed Calls. Missed calls notify once upon internet reconnection.

INSTRUCTION RULES:
- When a user asks "how do I..." or "where do I..." (e.g. "how to track my complaint"), give the EXACT FindMyThing navigation path from above (e.g., Profile Icon / Menu ≡ -> Account Details -> My Complaints -> Active / Closed tabs).
- If user asks about lost wallet/cards/phone/IDs: give urgent real-world safety actions (block cards/SIM/CEIR IMEI, police NCR) followed by exact FindMyThing steps ("I Lost Something").
- If user mentions ransom, upfront courier/reward money: strongly warn NEVER to pay upfront fees.
- Keep responses concise, structured with numbered/bulleted steps, and 100% accurate to FindMyThing.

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
                    publicId: generatePublicId(),
                    showNameToOthers: false,
                    location,
                    latitude,
                    longitude,
                    pushToken,
                    ...(isValidExpoPushToken(pushToken) ? { pushTokens: [pushToken] } : {}),
                    password: ''
                },
            });
            if (isValidExpoPushToken(pushToken)) {
                await detachPushTokensFromOtherUsers(user.id, pushToken, undefined);
            }
        } else {
            if (!user.publicId) {
                user.publicId = await ensureUserPublicId(user);
            }
            // User exists, update location/push token only with valid non-null values (never overwrite valid pushToken with null)
            try {
                const updateData: any = {};
                if (location) updateData.location = location;
                if (typeof latitude === 'number' && typeof longitude === 'number') {
                    updateData.latitude = latitude;
                    updateData.longitude = longitude;
                }
                if (isValidExpoPushToken(pushToken)) {
                    await detachPushTokensFromOtherUsers(user.id, pushToken, undefined);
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
        res.json({
            token,
            user: {
                id: user.id,
                name: user.name,
                phone: user.phone,
                email: user.email,
                publicId: user.publicId,
                showNameToOthers: user.showNameToOthers === true,
            }
        });
    } catch (error) {
        console.error('Phone auth error:', error);
        res.status(500).json({
            error: 'Phone auth failed',
            details: error instanceof Error ? error.message : String(error)
        });
    }
});

// Update personalization profile (name & name visibility toggle)
app.patch('/api/auth/profile', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { name, showNameToOthers } = req.body || {};

        const currentUser = await prisma.user.findUnique({ where: { id: userId } });
        if (!currentUser) return res.status(404).json({ error: 'User not found' });

        const updateData: any = {};
        if (typeof name === 'string') {
            const cleaned = name.trim();
            if (cleaned.length < 2) {
                return res.status(400).json({ error: 'Display name must be at least 2 characters.' });
            }
            if (cleaned.length > 60) {
                return res.status(400).json({ error: 'Display name must be 60 characters or fewer.' });
            }
            updateData.name = cleaned;
        }
        if (typeof showNameToOthers === 'boolean') {
            updateData.showNameToOthers = showNameToOthers;
        }
        if (!currentUser.publicId) {
            updateData.publicId = await ensureUserPublicId(currentUser);
        }

        const updated = Object.keys(updateData).length > 0
            ? await prisma.user.update({ where: { id: userId }, data: updateData })
            : currentUser;

        res.json({
            user: {
                id: updated.id,
                name: updated.name,
                phone: updated.phone,
                email: updated.email,
                publicId: updated.publicId,
                showNameToOthers: updated.showNameToOthers === true,
                visibleName: getVisibleUserName(updated, updated),
            },
        });
    } catch (error: any) {
        console.error('Update profile error:', error);
        res.status(500).json({ error: error?.message || 'Failed to update profile' });
    }
});

// Sync hashed phonebook contact numbers for contact-only name visibility
app.post('/api/users/me/contacts-sync', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { phoneHashes, phones } = req.body || {};
        const collected = new Set<string>();

        if (Array.isArray(phoneHashes)) {
            for (const h of phoneHashes) {
                if (typeof h === 'string' && /^[a-f0-9]{64}$/i.test(h.trim())) {
                    collected.add(h.trim().toLowerCase());
                }
                if (collected.size >= 5000) break;
            }
        }
        if (Array.isArray(phones) && collected.size < 5000) {
            for (const p of phones) {
                for (const h of getPhoneHashCandidates(String(p || ''))) {
                    collected.add(h);
                }
                if (collected.size >= 5000) break;
            }
        }

        const hashes = Array.from(collected).slice(0, 5000);
        await prisma.user.update({
            where: { id: userId },
            data: { knownContactHashes: hashes },
        });
        res.json({ success: true, count: hashes.length });
    } catch (error: any) {
        console.error('Sync contacts error:', error);
        res.status(500).json({ error: error?.message || 'Failed to sync contacts' });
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
            await detachPushTokensFromOtherUsers(userId, hasValidExpo ? pushToken : undefined, cleanDeviceToken || undefined);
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
        await prisma.$transaction(async (tx) => {
            const userComplaints = await tx.complaint.findMany({
                where: { userId },
                select: { id: true },
            });
            const complaintIds = userComplaints.map(c => c.id);

            const convFilters: any[] = [{ initiatorId: userId }, { recipientId: userId }];
            if (complaintIds.length > 0) {
                convFilters.push({ complaintId: { in: complaintIds } });
            }
            const userConvs = await tx.conversation.findMany({
                where: { OR: convFilters },
                select: { id: true },
            });
            const convIds = userConvs.map(c => c.id);

            if (convIds.length > 0) {
                await tx.message.deleteMany({ where: { conversationId: { in: convIds } } });
                await tx.callRequest.deleteMany({ where: { conversationId: { in: convIds } } });
                await tx.conversation.deleteMany({ where: { id: { in: convIds } } });
            }

            await tx.message.deleteMany({ where: { senderId: userId } });
            await tx.callRequest.deleteMany({ where: { OR: [{ initiatorId: userId }, { recipientId: userId }] } });
            await tx.notification.deleteMany({ where: { userId } });

            const ownedOrgs = await tx.organization.findMany({
                where: { creatorId: userId },
                select: { id: true },
            });
            const orgIds = ownedOrgs.map(o => o.id);

            const commFilters: any[] = [{ creatorId: userId }];
            if (orgIds.length > 0) {
                commFilters.push({ organizationId: { in: orgIds } });
            }
            const ownedComms = await tx.community.findMany({
                where: { OR: commFilters },
                select: { id: true },
            });
            const commIds = ownedComms.map(c => c.id);

            await tx.communityMember.deleteMany({
                where: { OR: [{ userId }, ...(commIds.length > 0 ? [{ communityId: { in: commIds } }] : [])] },
            });
            if (commIds.length > 0) {
                await tx.community.deleteMany({ where: { id: { in: commIds } } });
            }

            await tx.organizationAdmin.deleteMany({
                where: { OR: [{ userId }, ...(orgIds.length > 0 ? [{ organizationId: { in: orgIds } }] : [])] },
            });
            if (orgIds.length > 0) {
                await tx.organization.deleteMany({ where: { id: { in: orgIds } } });
            }

            await tx.complaint.deleteMany({ where: { userId } });

            const userItems = await tx.item.findMany({ where: { userId }, select: { id: true } });
            const itemIds = userItems.map(i => i.id);
            if (itemIds.length > 0) {
                await tx.question.deleteMany({ where: { itemId: { in: itemIds } } });
                await tx.item.deleteMany({ where: { id: { in: itemIds } } });
            }

            await tx.blockedUser.deleteMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } });
            await tx.userReport.deleteMany({ where: { OR: [{ reporterId: userId }, { reportedUserId: userId }] } });
            await tx.userMute.deleteMany({ where: { OR: [{ muterId: userId }, { mutedUserId: userId }] } });

            await tx.user.delete({ where: { id: userId } });
        });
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

async function fetchGoogleNearbyPlaces(lat: number, lng: number, key: string): Promise<NearbyPoiCandidate[]> {
    if (!key) return [];
    const attempts = [
        `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${lat},${lng}&radius=500&key=${encodeURIComponent(key)}`,
        `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${lat},${lng}&rankby=distance&type=establishment&key=${encodeURIComponent(key)}`,
        `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${lat},${lng}&radius=1500&key=${encodeURIComponent(key)}`,
    ];
    for (const url of attempts) {
        try {
            const gRes = await fetch(url);
            if (!gRes.ok) continue;
            const gData: any = await gRes.json();
            if (gData.status === 'OK' && Array.isArray(gData.results)) {
                const filtered = filterAndSortNearbyPois(gData.results, lat, lng, 1.5);
                if (filtered.length > 0) return filtered.slice(0, 15);
            } else if (gData.status === 'REQUEST_DENIED') {
                break;
            }
        } catch {}
    }
    return [];
}

app.get('/api/places/nearby', async (req, res) => {
    const lat = parseFloat(String(req.query.lat || ''));
    const lng = parseFloat(String(req.query.lng || ''));
    if (isNaN(lat) || isNaN(lng)) return res.json({ results: [] });

    const key = getGoogleMapsKey();
    try {
        const googlePois = await fetchGoogleNearbyPlaces(lat, lng, key);
        if (googlePois.length > 0) {
            return res.json({ results: googlePois, provider: 'google' });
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
    let overpassLandmarkCache: { name: string; vicinity: string; distanceKm: number } | null | undefined;
    const getOverpassLandmark = async () => {
        if (overpassLandmarkCache === undefined) {
            overpassLandmarkCache = await fetchOverpassNearestLandmark(lat, lng);
        }
        return overpassLandmarkCache;
    };

    try {
        const [geoRes, nearbyPois] = await Promise.all([
            fetch(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${encodeURIComponent(key)}`),
            fetchGoogleNearbyPlaces(lat, lng, key),
        ]);

        if (geoRes.ok) {
            const gData: any = await geoRes.json();
            if (gData.status === 'OK' && Array.isArray(gData.results) && gData.results.length > 0) {
                const overpassLandmark = nearbyPois.length === 0 ? await getOverpassLandmark() : null;
                const resolved = resolveGoogleGeocodeAddress({
                    geocodeResults: gData.results,
                    nearbyPois,
                    overpassLandmark,
                    lat,
                    lng,
                });
                if (resolved?.address) {
                    return res.json({ address: resolved.address, isExact: resolved.isExact, postalCode: resolved.postalCode, provider: 'google' });
                }
            }
        }

        if (nearbyPois.length > 0) {
            const resolved = resolveGoogleGeocodeAddress({
                geocodeResults: [],
                nearbyPois,
                lat,
                lng,
            });
            if (resolved?.address) {
                return res.json({ address: resolved.address, isExact: false, provider: 'google-nearby' });
            }
        }
    } catch {}

    // Fallback to OpenStreetMap Nominatim zoom=18 + Overpass nearest landmark
    try {
        const [nomRes, ovLandmark] = await Promise.all([
            fetch(
                `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=18&addressdetails=1`,
                { headers: { 'User-Agent': 'FindMyThingApp/1.0', 'Accept-Language': 'en-US,en;q=0.9' } }
            ).catch(() => null),
            getOverpassLandmark(),
        ]);

        let nomData: any = null;
        if (nomRes && nomRes.ok) {
            nomData = await nomRes.json();
        }
        const osmResolved = resolveOsmGeocodeAddress({ nomData, overpassLandmark: ovLandmark });
        if (osmResolved?.address) {
            return res.json({
                address: osmResolved.address,
                isExact: osmResolved.isExact,
                provider: nomData ? 'osm' : 'overpass',
            });
        }
    } catch {}
    res.json({ address: `Location (${lat.toFixed(4)}, ${lng.toFixed(4)})`, provider: 'coords' });
});

// ============= Call State Recovery & Feedback Endpoints =============

app.get('/api/calls/ice-servers', async (_req: any, res: any) => {
    try {
        const iceServers = await getIceServersConfig();
        res.json({ iceServers });
    } catch {
        res.json({
            iceServers: [
                { urls: 'stun:stun.l.google.com:19302' },
                { urls: 'stun:stun1.l.google.com:19302' },
            ],
        });
    }
});

app.get('/api/calls/pending', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const cutoff = new Date(Date.now() - 75 * 1000); // Active ringing calls within 75s
        const [call, viewer] = await Promise.all([
            prisma.callRequest.findFirst({
                where: {
                    recipientId: userId,
                    status: 'PENDING',
                    createdAt: { gte: cutoff },
                },
                orderBy: { createdAt: 'desc' },
                include: {
                    initiator: { select: VISIBLE_USER_SELECT },
                    complaint: { select: { id: true, name: true, userId: true } },
                },
            }),
            getViewerContext(userId),
        ]);
        if (!call) return res.json({ call: null });

        const safety = await getUserSafetyStatus(userId, call.initiatorId);
        if (safety.isEitherBlocked || safety.muteCalls) {
            return res.json({ call: null });
        }

        let parsedSdp = null;
        try { parsedSdp = call.sdp ? JSON.parse(call.sdp) : null; } catch {}
        const rawIce = pendingCallIceMap.get(call.conversationId) || [];
        const iceCandidates = rawIce
            .filter((entry) => entry && entry.senderId !== userId && entry.candidate)
            .map((entry) => entry.candidate);

        const callRole = call.complaintId && call.complaint?.userId === userId
            ? 'FOUNDER_TO_VICTIM'
            : (call.complaintId ? 'VICTIM_TO_FOUNDER' : 'DIRECT');

        res.json({
            call: {
                callRequestId: call.id,
                conversationId: call.conversationId,
                senderId: call.initiatorId,
                senderName: getVisibleUserName(call.initiator, viewer, 'Unknown'),
                sdp: parsedSdp,
                iceCandidates,
                createdAt: call.createdAt,
                complaintId: call.complaintId || undefined,
                complaintName: call.complaint?.name || undefined,
                linkedItemId: call.linkedItemId || undefined,
                callRole,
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
        const viewer = await getViewerContext(userId);

        let call = await prisma.callRequest.findFirst({
            where: {
                conversationId,
                recipientId: userId,
                status: 'PENDING',
                createdAt: { gte: cutoff },
            },
            orderBy: { createdAt: 'desc' },
            include: {
                initiator: { select: VISIBLE_USER_SELECT },
                complaint: { select: { id: true, name: true, userId: true } },
            },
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
                include: {
                    initiator: { select: VISIBLE_USER_SELECT },
                    complaint: { select: { id: true, name: true, userId: true } },
                },
            });
            alreadyAccepted = Boolean(call && call.status === 'ACCEPTED');
        }

        if (!call) return res.json({ call: null });

        let parsedSdp = null;
        try { parsedSdp = call.sdp ? JSON.parse(call.sdp) : null; } catch {}
        const rawIce = pendingCallIceMap.get(conversationId) || [];
        const iceCandidates = rawIce
            .filter((entry) => entry && entry.senderId !== userId && entry.candidate)
            .map((entry) => entry.candidate);

        const callRole = call.complaintId && call.complaint?.userId === userId
            ? 'FOUNDER_TO_VICTIM'
            : (call.complaintId ? 'VICTIM_TO_FOUNDER' : 'DIRECT');

        res.json({
            alreadyAccepted,
            call: {
                callRequestId: call.id,
                conversationId: call.conversationId,
                senderId: call.initiatorId,
                senderName: getVisibleUserName(call.initiator, viewer, 'Unknown'),
                status: call.status,
                sdp: parsedSdp,
                iceCandidates,
                complaintId: call.complaintId || undefined,
                complaintName: call.complaint?.name || undefined,
                linkedItemId: call.linkedItemId || undefined,
                callRole,
            }
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// REST ICE exchange fallback so ICE never fails even if WebSocket momentarily reconnects during a call
app.post('/api/calls/:id/ice', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const { candidate } = req.body || {};
        if (!candidate) return res.status(400).json({ error: 'candidate required' });
        const call = await prisma.callRequest.findUnique({ where: { id } });
        if (!call || (call.initiatorId !== userId && call.recipientId !== userId)) {
            return res.status(404).json({ error: 'Call not found' });
        }
        const list = pendingCallIceMap.get(call.conversationId) || [];
        if (list.length < 80) {
            list.push({ senderId: userId, candidate });
            pendingCallIceMap.set(call.conversationId, list);
        }
        const otherId = call.initiatorId === userId ? call.recipientId : call.initiatorId;
        wsBroadcastToUser(otherId, {
            type: 'ICE_CANDIDATE',
            conversationId: call.conversationId,
            candidate,
            senderId: userId,
        });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/calls/:id/ice', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const call = await prisma.callRequest.findUnique({ where: { id } });
        if (!call || (call.initiatorId !== userId && call.recipientId !== userId)) {
            return res.status(404).json({ error: 'Call not found' });
        }
        const rawIce = pendingCallIceMap.get(call.conversationId) || [];
        const iceCandidates = rawIce
            .filter((entry) => entry && entry.senderId !== userId && entry.candidate)
            .map((entry) => entry.candidate);
        res.json({ iceCandidates });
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
        const call = await prisma.callRequest.findUnique({
            where: { id },
            include: { initiator: { select: VISIBLE_USER_SELECT } },
        });
        if (!call) return res.status(404).json({ error: 'Call not found' });
        const wasPending = call.status === 'PENDING';
        await prisma.callRequest.update({
            where: { id },
            data: { status: wasPending ? 'MISSED' : 'ENDED', endedAt: new Date() }
        });
        pendingCallIceMap.delete(call.conversationId);
        const peerId = call.initiatorId === req.user.id ? call.recipientId : call.initiatorId;
        wsBroadcastToUser(peerId, { type: 'CALL_ENDED', conversationId: call.conversationId });
        const peerUser = await prisma.user.findUnique({ where: { id: peerId } });
        const cName = getVisibleUserName(call.initiator, peerUser, 'User');
        const isCallerEndingMissed = wasPending && call.recipientId !== req.user.id;
        if (isCallerEndingMissed) {
            await prisma.notification.create({
                data: {
                    userId: call.recipientId,
                    title: `Missed call from ${cName}`,
                    message: `You missed a call from ${cName}. Tap to chat or call back.`,
                    type: 'MISSED_CALL',
                    payload: JSON.stringify({
                        conversationId: call.conversationId,
                        senderId: call.initiatorId,
                        senderName: cName,
                        callRequestId: call.id,
                        missedAlerted: false,
                        url: '/calls',
                    }),
                },
            }).catch(() => {});
        }
        try {
            const peerUser = await prisma.user.findUnique({ where: { id: peerId } });
            if (peerUser) {
                await sendPushToUser(peerUser, 'Call ended', 'Call ended', {
                    type: 'CALL_CANCELLED',
                    conversationId: call.conversationId,
                    callRequestId: id,
                }, { silentDataOnly: true });

                if (isCallerEndingMissed) {
                    await sendPushToUser(
                        peerUser,
                        `Missed call from ${cName}`,
                        `You missed a call from ${cName}. Tap to chat or call back.`,
                        {
                            type: 'MISSED_CALL',
                            conversationId: call.conversationId,
                            senderId: call.initiatorId,
                            senderName: cName,
                            callRequestId: call.id,
                            url: '/calls',
                        },
                        { channelId: 'alerts_v3' }
                    );
                }
            }
        } catch {}
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Mark a missed call alert as already pushed/shown locally so it does not double-notify when reopening app
app.post('/api/calls/:id/mark-missed-alerted', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const notifs = await prisma.notification.findMany({
            where: { userId, type: 'MISSED_CALL' },
            orderBy: { createdAt: 'desc' },
            take: 25,
        });
        for (const n of notifs) {
            try {
                const payload = n.payload ? JSON.parse(n.payload) : {};
                if (payload.callRequestId === id && payload.missedAlerted === false) {
                    await prisma.notification.update({
                        where: { id: n.id },
                        data: { payload: JSON.stringify({ ...payload, missedAlerted: true }) },
                    });
                }
            } catch {}
        }
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Save founder feedback ("ITEM_OWNER_FOUND" | "NOT_AN_OWNER") or victim reaction ("CONFIRMED_HELPFUL" | "NOT_MY_ITEM" | "SUSPICIOUS")
app.post('/api/calls/:id/feedback', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const { founderFeedback, victimReaction, reportReason } = req.body || {};

        const call = await prisma.callRequest.findUnique({
            where: { id },
            include: {
                complaint: true,
                conversation: true,
                initiator: { select: VISIBLE_USER_SELECT },
                recipient: { select: VISIBLE_USER_SELECT },
            },
        });
        if (!call || (call.initiatorId !== userId && call.recipientId !== userId)) {
            return res.status(404).json({ error: 'Call record not found' });
        }

        const effectiveComplaintId = call.complaintId || call.conversation?.complaintId || null;
        const complaint = call.complaint || (effectiveComplaintId
            ? await prisma.complaint.findUnique({ where: { id: effectiveComplaintId } })
            : null);

        let linkedItemId = call.linkedItemId || null;
        if (!linkedItemId && complaint && call.initiatorId !== complaint.userId) {
            const createdItem = await ensureFounderTrackedItemForComplaint(call.initiatorId, complaint);
            linkedItemId = createdItem.id;
        }

        const updateData: any = {};
        if (linkedItemId && linkedItemId !== call.linkedItemId) {
            updateData.linkedItemId = linkedItemId;
        }
        if (effectiveComplaintId && effectiveComplaintId !== call.complaintId) {
            updateData.complaintId = effectiveComplaintId;
        }

        const now = new Date();
        let nextFounderFeedback = call.founderFeedback;
        let nextVictimReaction = call.victimReaction;

        if (typeof founderFeedback === 'string' && call.initiatorId === userId) {
            const validFounder = ['ITEM_OWNER_FOUND', 'NOT_AN_OWNER'];
            if (!validFounder.includes(founderFeedback)) {
                return res.status(400).json({ error: 'Invalid founderFeedback value' });
            }
            nextFounderFeedback = founderFeedback;
            updateData.founderFeedback = founderFeedback;
            updateData.founderFeedbackAt = now;
        }

        if (typeof victimReaction === 'string' && call.recipientId === userId) {
            const validVictim = ['CONFIRMED_HELPFUL', 'NOT_MY_ITEM', 'SUSPICIOUS'];
            if (!validVictim.includes(victimReaction)) {
                return res.status(400).json({ error: 'Invalid victimReaction value' });
            }
            nextVictimReaction = victimReaction;
            updateData.victimReaction = victimReaction;
            updateData.victimReactionAt = now;
        }

        const updatedCall = await prisma.callRequest.update({
            where: { id },
            data: updateData,
        });

        // Synchronize linked Item and Complaint statuses from founder & victim responses
        let updatedItemStatus: string | undefined;
        let updatedComplaintStatus: string | undefined;

        if (linkedItemId) {
            if (nextFounderFeedback === 'NOT_AN_OWNER' || nextVictimReaction === 'NOT_MY_ITEM' || nextVictimReaction === 'SUSPICIOUS') {
                updatedItemStatus = 'CLOSED';
            } else if (nextFounderFeedback === 'ITEM_OWNER_FOUND' && nextVictimReaction === 'CONFIRMED_HELPFUL') {
                updatedItemStatus = 'RECOVERED';
            } else if (nextFounderFeedback === 'ITEM_OWNER_FOUND' || nextVictimReaction === 'CONFIRMED_HELPFUL') {
                updatedItemStatus = 'CLAIMED';
            } else {
                updatedItemStatus = 'NOTIFIED';
            }

            await prisma.item.update({
                where: { id: linkedItemId },
                data: {
                    status: updatedItemStatus,
                    ...(updatedItemStatus === 'CLAIMED' || updatedItemStatus === 'RECOVERED'
                        ? { claimedByUserId: complaint?.userId || call.recipientId }
                        : {}),
                    ...(updatedItemStatus === 'RECOVERED' ? { recoveredAt: now } : {}),
                },
            }).catch(() => {});
        }

        if (complaint) {
            if (nextFounderFeedback === 'ITEM_OWNER_FOUND' && nextVictimReaction === 'CONFIRMED_HELPFUL') {
                updatedComplaintStatus = 'RESOLVED';
                await prisma.complaint.update({
                    where: { id: complaint.id },
                    data: { status: 'RESOLVED', resolvedAt: now },
                }).catch(() => {});
            } else if (nextFounderFeedback === 'NOT_AN_OWNER' || nextVictimReaction === 'NOT_MY_ITEM' || nextVictimReaction === 'SUSPICIOUS') {
                if (complaint.status === 'NOTIFIED') {
                    updatedComplaintStatus = 'OPEN';
                    await prisma.complaint.update({
                        where: { id: complaint.id },
                        data: { status: 'OPEN' },
                    }).catch(() => {});
                }
            } else if (nextFounderFeedback === 'ITEM_OWNER_FOUND' && complaint.status === 'OPEN') {
                updatedComplaintStatus = 'NOTIFIED';
                await prisma.complaint.update({
                    where: { id: complaint.id },
                    data: { status: 'NOTIFIED' },
                }).catch(() => {});
            }
        }

        // Notify the other party and track victim suspicious reaction if reported
        if (typeof founderFeedback === 'string' && call.initiatorId === userId) {
            const recipientViewer = await getViewerContext(call.recipientId);
            const founderLabel = getVisibleUserName(call.initiator, recipientViewer, 'Founder');
            const itemTitle = complaint?.name ? `"${complaint.name}"` : 'your lost item';
            await notifyUserAction({
                userId: call.recipientId,
                userObj: recipientViewer || undefined,
                title: founderFeedback === 'ITEM_OWNER_FOUND'
                    ? 'Founder Marked: Item Owner Found 🎉'
                    : 'Call Update: Not an Owner',
                message: founderFeedback === 'ITEM_OWNER_FOUND'
                    ? `${founderLabel} reported that the owner of ${itemTitle} was found during your call. Confirm or share your reaction in Call History.`
                    : `${founderLabel} marked the call about ${itemTitle} as not matching the owner.`,
                type: 'FOUNDER_CALL_FEEDBACK',
                url: '/calls',
                payload: {
                    callRequestId: call.id,
                    conversationId: call.conversationId,
                    complaintId: complaint?.id,
                    linkedItemId,
                    founderFeedback,
                },
            });
        }

        if (typeof victimReaction === 'string' && call.recipientId === userId) {
            if (victimReaction === 'SUSPICIOUS') {
                await prisma.userReport.create({
                    data: {
                        reporterId: userId,
                        reportedUserId: call.initiatorId,
                        reason: String(reportReason || 'Suspicious or unhelpful founder call').trim(),
                        details: complaint?.name ? `Call regarding complaint "${complaint.name}" (${complaint.id})` : 'Founder call feedback',
                        contextType: 'CALL',
                        conversationId: call.conversationId,
                    },
                }).catch(() => {});
            }

            const founderViewer = await getViewerContext(call.initiatorId);
            const victimLabel = getVisibleUserName(call.recipient, founderViewer, 'Owner');
            const reactionLabel = victimReaction === 'CONFIRMED_HELPFUL'
                ? 'confirmed owner match & helpful call'
                : victimReaction === 'NOT_MY_ITEM'
                    ? 'noted this was not their item'
                    : 'flagged a concern from the call';
            await notifyUserAction({
                userId: call.initiatorId,
                userObj: founderViewer || undefined,
                title: 'Owner Call Reaction Received',
                message: `${victimLabel} ${reactionLabel}${complaint?.name ? ` for "${complaint.name}"` : ''}.`,
                type: 'VICTIM_CALL_REACTION',
                url: '/account',
                payload: {
                    callRequestId: call.id,
                    complaintId: complaint?.id,
                    linkedItemId,
                    victimReaction,
                },
            });
        }

        res.json({
            success: true,
            call: updatedCall,
            itemStatus: updatedItemStatus,
            complaintStatus: updatedComplaintStatus,
            linkedItemId,
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message || 'Failed to save call feedback' });
    }
});

// Call History for current user (excludes entries deleted by this user)
app.get('/api/calls/history', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const [calls, viewer, mutes, blocks] = await Promise.all([
            prisma.callRequest.findMany({
                where: {
                    OR: [{ initiatorId: userId }, { recipientId: userId }],
                    NOT: { hiddenByUserIds: { has: userId } },
                },
                orderBy: { createdAt: 'desc' },
                take: 80,
                include: {
                    initiator: { select: VISIBLE_USER_SELECT },
                    recipient: { select: VISIBLE_USER_SELECT },
                    complaint: { select: { id: true, name: true, status: true, userId: true } },
                },
            }),
            getViewerContext(userId),
            prisma.userMute.findMany({ where: { muterId: userId } }),
            prisma.blockedUser.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } }),
        ]);
        const muteMap = new Map(mutes.map(m => [m.mutedUserId, m]));
        const blockedByMeSet = new Set(blocks.filter(b => b.blockerId === userId).map(b => b.blockedId));
        const blockedMeSet = new Set(blocks.filter(b => b.blockedId === userId).map(b => b.blockerId));

        const founderIds = calls
            .filter((c: any) => c.complaintId && c.complaint?.userId && c.initiatorId !== c.complaint.userId)
            .map((c: any) => c.initiatorId);
        const founderStatsMap = await getFounderStatsMap(founderIds);

        const formatted = calls.map((c: any) => {
            const isOutgoing = c.initiatorId === userId;
            const other = isOutgoing ? c.recipient : c.initiator;
            const otherUserId = other?.id || (isOutgoing ? c.recipientId : c.initiatorId);
            const mute = muteMap.get(otherUserId);
            const durationSeconds = c.endedAt && c.createdAt && c.status === 'ENDED'
                ? Math.max(0, Math.round((new Date(c.endedAt).getTime() - new Date(c.createdAt).getTime()) / 1000))
                : 0;
            const isFounderToVictim = Boolean(c.complaintId && c.complaint?.userId && c.initiatorId !== c.complaint.userId);
            return {
                id: c.id,
                conversationId: c.conversationId,
                status: c.status,
                direction: isOutgoing ? 'outgoing' : 'incoming',
                otherUserId,
                otherName: getVisibleUserName(other, viewer, 'User'),
                muteChat: Boolean(mute?.muteChat),
                muteCalls: Boolean(mute?.muteCalls),
                isBlockedByMe: blockedByMeSet.has(otherUserId),
                hasBlockedMe: blockedMeSet.has(otherUserId),
                createdAt: c.createdAt,
                endedAt: c.endedAt,
                durationSeconds,
                complaintId: c.complaintId || undefined,
                complaintName: c.complaint?.name || undefined,
                complaintStatus: c.complaint?.status || undefined,
                linkedItemId: c.linkedItemId || undefined,
                founderFeedback: c.founderFeedback || undefined,
                victimReaction: c.victimReaction || undefined,
                callRole: isFounderToVictim ? 'FOUNDER_TO_VICTIM' : (c.complaintId ? 'VICTIM_TO_FOUNDER' : 'DIRECT'),
                founderStats: isFounderToVictim ? founderStatsMap.get(c.initiatorId) || undefined : undefined,
            };
        });
        res.json(formatted);
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Delete a single call history entry for current user
app.delete('/api/calls/:id', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const call = await prisma.callRequest.findUnique({ where: { id } });
        if (!call || (call.initiatorId !== userId && call.recipientId !== userId)) {
            return res.status(404).json({ error: 'Call record not found' });
        }
        const updatedHidden = Array.from(new Set([...(call.hiddenByUserIds || []), userId]));
        if (updatedHidden.includes(call.initiatorId) && updatedHidden.includes(call.recipientId) && call.status !== 'PENDING') {
            await prisma.callRequest.delete({ where: { id } });
        } else {
            await prisma.callRequest.update({
                where: { id },
                data: { hiddenByUserIds: updatedHidden },
            });
        }
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Clear all call history entries for current user
app.delete('/api/calls', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const userCalls = await prisma.callRequest.findMany({
            where: {
                OR: [{ initiatorId: userId }, { recipientId: userId }],
                status: { not: 'PENDING' },
                NOT: { hiddenByUserIds: { has: userId } },
            },
            select: { id: true, initiatorId: true, recipientId: true, hiddenByUserIds: true },
        });
        await Promise.all(
            userCalls.map((c) => {
                const updatedHidden = Array.from(new Set([...(c.hiddenByUserIds || []), userId]));
                if (updatedHidden.includes(c.initiatorId) && updatedHidden.includes(c.recipientId)) {
                    return prisma.callRequest.delete({ where: { id: c.id } });
                }
                return prisma.callRequest.update({
                    where: { id: c.id },
                    data: { hiddenByUserIds: updatedHidden },
                });
            })
        );
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Unseen missed call notifications delivered strictly once when reconnecting to internet
app.get('/api/calls/missed-unseen', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const since = new Date(Date.now() - 48 * 60 * 60 * 1000);
        const notifs = await prisma.notification.findMany({
            where: {
                userId,
                type: 'MISSED_CALL',
                createdAt: { gte: since },
            },
            orderBy: { createdAt: 'desc' },
            take: 10,
        });

        const unseen: any[] = [];
        for (const n of notifs) {
            try {
                const payload = n.payload ? JSON.parse(n.payload) : {};
                if (payload.missedAlerted === false) {
                    const senderId = payload.senderId ? String(payload.senderId) : '';
                    let skipAlert = false;
                    if (senderId) {
                        const safety = await getUserSafetyStatus(userId, senderId);
                        if (safety.isEitherBlocked || safety.muteCalls) {
                            skipAlert = true;
                        }
                    }
                    if (!skipAlert) {
                        unseen.push({
                            notificationId: n.id,
                            title: n.title,
                            message: n.message,
                            conversationId: payload.conversationId,
                            senderId: payload.senderId,
                            senderName: payload.senderName || 'Someone',
                            callRequestId: payload.callRequestId,
                            createdAt: n.createdAt,
                        });
                    }
                    await prisma.notification.update({
                        where: { id: n.id },
                        data: { payload: JSON.stringify({ ...payload, missedAlerted: true }) },
                    });
                }
            } catch {}
        }

        res.json({ missedCalls: unseen });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

function buildLeadFromNotification(notif: any, payload: any, foundItem: any, viewer?: NameViewerContext | null) {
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
            founderName: getVisibleUserName(foundItem.user, viewer, 'Founder'),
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
        if (!user.publicId) {
            (user as any).publicId = await ensureUserPublicId(user);
        }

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
                include: { user: { select: VISIBLE_USER_SELECT } },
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
                leads.push(buildLeadFromNotification(notif, payload, foundItem, user));
            }
            return { ...c, leads };
        });

        const founderCalls = await prisma.callRequest.findMany({
            where: { initiatorId: req.user.id, complaintId: { not: null } },
            orderBy: { createdAt: 'desc' },
            include: { complaint: { select: { id: true, name: true, status: true } } },
        });
        const callTrackByItem = new Map<string, any>();
        for (const fc of founderCalls) {
            if (fc.linkedItemId && !callTrackByItem.has(fc.linkedItemId)) {
                callTrackByItem.set(fc.linkedItemId, {
                    callRequestId: fc.id,
                    complaintId: fc.complaintId,
                    complaintName: fc.complaint?.name,
                    complaintStatus: fc.complaint?.status,
                    founderFeedback: fc.founderFeedback,
                    victimReaction: fc.victimReaction,
                    status: fc.status,
                });
            }
        }
        const founderStatsMap = await getFounderStatsMap([req.user.id]);
        const enrichedItems = (user.items || []).map((it: any) => ({
            ...it,
            callTrack: callTrackByItem.get(it.id) || null,
        }));

        const safeUser: any = { ...user };
        delete safeUser.knownContactHashes;
        res.json({
            ...safeUser,
            items: enrichedItems,
            founderStats: founderStatsMap.get(req.user.id) || { totalCalls: 0, helpfulCount: 0, notMatchCount: 0, suspiciousCount: 0 },
            showNameToOthers: user.showNameToOthers === true,
            complaints: enrichedComplaints,
        });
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

        const [leadItems, linkedComplaints, viewer] = await Promise.all([
            itemIds.size > 0
                ? prisma.item.findMany({
                    where: { id: { in: Array.from(itemIds) } },
                    include: { user: { select: VISIBLE_USER_SELECT } },
                })
                : [],
            complaintIds.size > 0
                ? prisma.complaint.findMany({
                    where: { id: { in: Array.from(complaintIds) } },
                    select: { id: true, status: true },
                })
                : [],
            getViewerContext(req.user.id),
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
            const lead = foundItem ? buildLeadFromNotification(notification, updatedPayload, foundItem, viewer) : null;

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
app.post('/api/items/preview-matches', authenticateToken, async (req, res) => {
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

const textGeocodeCache = new Map<string, { lat: number; lng: number } | null>();

async function geocodeTextLocationCached(rawLocation?: string | null): Promise<{ lat: number; lng: number } | null> {
    const cleaned = String(rawLocation || '').trim();
    if (cleaned.length < 2) return null;
    const key = cleaned.toLowerCase();
    if (textGeocodeCache.has(key)) return textGeocodeCache.get(key) || null;

    const gKey = getGoogleMapsKey();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1800);
    try {
        if (gKey) {
            const r = await fetch(
                `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(cleaned)}&key=${encodeURIComponent(gKey)}`,
                { signal: controller.signal }
            ).catch(() => null);
            if (r && r.ok) {
                const d: any = await r.json().catch(() => null);
                const loc = d?.results?.[0]?.geometry?.location;
                if (typeof loc?.lat === 'number' && typeof loc?.lng === 'number') {
                    const hit = { lat: loc.lat, lng: loc.lng };
                    textGeocodeCache.set(key, hit);
                    return hit;
                }
            }
        }
        const pRes = await fetch(
            `https://photon.komoot.io/api/?q=${encodeURIComponent(cleaned)}&limit=1`,
            { headers: { 'User-Agent': 'FindMyThingApp/1.0' }, signal: controller.signal }
        ).catch(() => null);
        if (pRes && pRes.ok) {
            const pData: any = await pRes.json().catch(() => null);
            const coords = pData?.features?.[0]?.geometry?.coordinates;
            if (Array.isArray(coords) && typeof coords[1] === 'number' && typeof coords[0] === 'number') {
                const hit = { lat: coords[1], lng: coords[0] };
                textGeocodeCache.set(key, hit);
                return hit;
            }
        }
    } catch {
    } finally {
        clearTimeout(timeout);
    }
    textGeocodeCache.set(key, null);
    return null;
}

app.post('/api/items', async (req, res) => {
    try {
        const { name, category, location, date, description, contactInfo, imageUri, imageUris, questions, userId, latitude, longitude, notifyRadius, targetCommunityId, targetOrganizationId, skipNotifications } = req.body;

        // Handle both imageUri (single) and imageUris (array)
        const images = imageUris || (imageUri ? [imageUri] : []);
        let parsedLat = typeof latitude === 'number' ? latitude : (latitude ? parseFloat(latitude) : null);
        let parsedLon = typeof longitude === 'number' ? longitude : (longitude ? parseFloat(longitude) : null);
        if ((parsedLat === null || Number.isNaN(parsedLat) || parsedLon === null || Number.isNaN(parsedLon)) && location) {
            const resolved = await geocodeTextLocationCached(String(location));
            if (resolved) {
                parsedLat = resolved.lat;
                parsedLon = resolved.lng;
            }
        }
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

// Create Complaint (Requires authentication + optional phone, exposePhoneNumber, and push notifications)
app.post('/api/complaints', authenticateToken, async (req: any, res) => {
    try {
        const authenticatedId = req.user.id;
        const {
            name,
            category,
            location,
            date,
            description,
            contactInfo,
            exposePhoneNumber,
            imageUris,
            cashPrize,
            latitude,
            longitude,
            notifyRadius,
            targetCommunityId,
            targetOrganizationId
        } = req.body;

        const cleanContact = (contactInfo && String(contactInfo).trim()) || null;
        const canExposePhone = Boolean(exposePhoneNumber) && Boolean(cleanContact);
        let parsedLat = typeof latitude === 'number' ? latitude : (latitude ? parseFloat(latitude) : null);
        let parsedLon = typeof longitude === 'number' ? longitude : (longitude ? parseFloat(longitude) : null);
        if ((parsedLat === null || Number.isNaN(parsedLat) || parsedLon === null || Number.isNaN(parsedLon)) && location) {
            const resolved = await geocodeTextLocationCached(String(location));
            if (resolved) {
                parsedLat = resolved.lat;
                parsedLon = resolved.lng;
            }
        }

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
                userId: authenticatedId,
                cashPrize: cashPrize || null,
                latitude: parsedLat,
                longitude: parsedLon,
                notifyRadius: notifyRadius || 5,
                targetCommunityId: targetCommunityId || null,
                targetOrganizationId: targetOrganizationId || null,
            },
        });

        // Notify relevant users BEFORE finalizing response so push delivery never gets cut off
        try {
            await dispatchAreaAlertNotifications({
                creatorUserId: authenticatedId,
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

        // Only run paid Gemini AI search for authenticated users; guests get free local fuzzy matching
        if (currentUser && process.env.GEMINI_API_KEY) {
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

        const { query, category, claimedBy, excludeClaimed, communityId, orgId, lat, lng, radius } = req.query;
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

        if (category && String(category).trim() && String(category).trim().toLowerCase() !== 'all') {
            where.category = { contains: String(category).trim(), mode: 'insensitive' as const };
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
            include: {
                questions: true,
                user: { select: { latitude: true, longitude: true } },
            },
        });

        items = filterVisibleItems(items, currentUser);

        const rawLat = lat !== undefined ? parseFloat(String(lat)) : currentUser?.latitude;
        const rawLng = lng !== undefined ? parseFloat(String(lng)) : currentUser?.longitude;
        const hasValidCoords =
            typeof rawLat === 'number' &&
            Number.isFinite(rawLat) &&
            typeof rawLng === 'number' &&
            Number.isFinite(rawLng);

        let fallbackGeocodeBudget = 6;
        let enrichedItems = await Promise.all(items.map(async (item: any) => {
            const reporterLatitude = typeof item.user?.latitude === 'number' && Number.isFinite(item.user.latitude) ? item.user.latitude : null;
            const reporterLongitude = typeof item.user?.longitude === 'number' && Number.isFinite(item.user.longitude) ? item.user.longitude : null;
            let resolvedLat = typeof item.latitude === 'number' && Number.isFinite(item.latitude) ? item.latitude : reporterLatitude;
            let resolvedLng = typeof item.longitude === 'number' && Number.isFinite(item.longitude) ? item.longitude : reporterLongitude;

            if ((resolvedLat === null || resolvedLng === null) && item.location && fallbackGeocodeBudget > 0) {
                fallbackGeocodeBudget -= 1;
                const g = await geocodeTextLocationCached(item.location);
                if (g) {
                    resolvedLat = g.lat;
                    resolvedLng = g.lng;
                }
            }

            const hasItemCoords = typeof resolvedLat === 'number' && typeof resolvedLng === 'number';
            const distanceKm = hasValidCoords && hasItemCoords
                ? Number(calculateDistance(rawLat, rawLng, resolvedLat as number, resolvedLng as number).toFixed(2))
                : null;
            const { user: _u, ...rest } = item;
            return {
                ...rest,
                latitude: resolvedLat,
                longitude: resolvedLng,
                reporterLatitude,
                reporterLongitude,
                distanceKm,
                contactInfo: currentUser ? item.contactInfo : null,
            };
        }));

        // Apply radius filter if provided and not filtering by community/org
        if (radius !== undefined && !communityId && !orgId && hasValidCoords) {
            const searchRadius = parseFloat(String(radius));
            if (Number.isFinite(searchRadius) && searchRadius > 0) {
                enrichedItems = enrichedItems.filter(
                    (it: any) => it.distanceKm !== null && it.distanceKm <= searchRadius
                );
            }
        }

        if (hasValidCoords) {
            enrichedItems.sort((a: any, b: any) => {
                if (a.distanceKm !== null && b.distanceKm !== null) {
                    return a.distanceKm - b.distanceKm;
                }
                if (a.distanceKm !== null) return -1;
                if (b.distanceKm !== null) return 1;
                return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
            });
        }

        res.json(enrichedItems);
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

        const { query, category, communityId, orgId, lat, lng, radius } = req.query;
        let where: any = { status: { in: ['OPEN', 'NOTIFIED'] } };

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

        if (category && String(category).trim() && String(category).trim().toLowerCase() !== 'all') {
            where.category = { contains: String(category).trim(), mode: 'insensitive' as const };
        }

        if (communityId) {
            where.targetCommunityId = String(communityId);
        } else if (orgId) {
            where.targetOrganizationId = String(orgId);
        }

        let complaints = await prisma.complaint.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            include: {
                user: { select: { latitude: true, longitude: true } },
            },
        });

        const rawLat = lat !== undefined ? parseFloat(String(lat)) : currentUser?.latitude;
        const rawLng = lng !== undefined ? parseFloat(String(lng)) : currentUser?.longitude;
        const hasValidCoords =
            typeof rawLat === 'number' &&
            Number.isFinite(rawLat) &&
            typeof rawLng === 'number' &&
            Number.isFinite(rawLng);

        let complaintGeocodeBudget = 6;
        let enrichedComplaints = await Promise.all(complaints.map(async (complaint: any) => {
            const reporterLatitude = typeof complaint.user?.latitude === 'number' && Number.isFinite(complaint.user.latitude) ? complaint.user.latitude : null;
            const reporterLongitude = typeof complaint.user?.longitude === 'number' && Number.isFinite(complaint.user.longitude) ? complaint.user.longitude : null;
            let resolvedLat = typeof complaint.latitude === 'number' && Number.isFinite(complaint.latitude) ? complaint.latitude : reporterLatitude;
            let resolvedLng = typeof complaint.longitude === 'number' && Number.isFinite(complaint.longitude) ? complaint.longitude : reporterLongitude;

            if ((resolvedLat === null || resolvedLng === null) && complaint.location && complaintGeocodeBudget > 0) {
                complaintGeocodeBudget -= 1;
                const g = await geocodeTextLocationCached(complaint.location);
                if (g) {
                    resolvedLat = g.lat;
                    resolvedLng = g.lng;
                }
            }

            const hasComplaintCoords = typeof resolvedLat === 'number' && typeof resolvedLng === 'number';
            const distanceKm = hasValidCoords && hasComplaintCoords
                ? Number(calculateDistance(rawLat, rawLng, resolvedLat as number, resolvedLng as number).toFixed(2))
                : null;
            const { user: _u, ...rest } = complaint;
            return {
                ...rest,
                latitude: resolvedLat,
                longitude: resolvedLng,
                reporterLatitude,
                reporterLongitude,
                distanceKm,
            };
        }));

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
            contactInfo: currentUser && (c.exposePhoneNumber || c.userId === currentUser.id) ? c.contactInfo : null,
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
        const [complaint, viewer]: [any, NameViewerContext | null] = await Promise.all([
            prisma.complaint.findUnique({
                where: { id },
                include: { user: { select: VISIBLE_USER_SELECT } },
            }),
            getViewerContext(requesterId),
        ]);
        if (!complaint) {
            return res.status(404).json({ error: 'Complaint not found' });
        }

        const isOwner = requesterId && complaint.userId === requesterId;
        if (!requesterId || (!complaint.exposePhoneNumber && !isOwner)) {
            complaint.contactInfo = null;
        }
        if (complaint.user) {
            complaint.user = {
                id: complaint.user.id,
                name: isOwner ? complaint.user.name : getVisibleUserName(complaint.user, viewer),
            };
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
        const { status, closureReason, reopenReason, resolvedAt, name, category, location, date, description, contactInfo, exposePhoneNumber, imageUris, notifyRadius, targetCommunityId, targetOrganizationId, latitude, longitude } = req.body;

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
        if (latitude !== undefined && latitude !== null && !isNaN(Number(latitude))) data.latitude = Number(latitude);
        if (longitude !== undefined && longitude !== null && !isNaN(Number(longitude))) data.longitude = Number(longitude);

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
            const [claimer, ownerViewer] = await Promise.all([
                userId ? prisma.user.findUnique({ where: { id: userId }, select: VISIBLE_USER_SELECT }) : Promise.resolve(null),
                prisma.user.findUnique({ where: { id: item.userId } }),
            ]);
            const claimerLabel = getVisibleUserName(claimer, ownerViewer, 'Someone');
            await notifyUserAction({
                userId: item.userId,
                userObj: ownerViewer || undefined,
                title: 'Reported Item Claimed',
                message: `${claimerLabel} has confirmed claiming "${item.name}".`,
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
        const [comm, viewer] = await Promise.all([
            prisma.community.findUnique({
                where: { id },
                include: {
                    organization: true,
                    members: {
                        where: { role: { not: 'PENDING' } },
                        include: {
                            user: { select: VISIBLE_USER_SELECT }
                        },
                        orderBy: { createdAt: 'asc' }
                    }
                }
            }),
            getViewerContext(req.user.id),
        ]);
        if (!comm) return res.status(404).json({ error: 'Community not found' });
        // Check if requester is a member (non-pending)
        const isMember = comm.members.some((m: any) => m.userId === req.user.id);
        if (!isMember) return res.status(403).json({ error: 'You are not a member of this community' });
        res.json({
            ...comm,
            members: (comm.members || []).map((m: any) => ({
                ...m,
                user: m.user ? {
                    id: m.user.id,
                    name: getVisibleUserName(m.user, viewer, 'Member'),
                    publicId: m.user.publicId || null,
                } : null,
            })),
        });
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
        const [comms, viewer] = await Promise.all([
            prisma.community.findMany({
                where: { members: { some: { userId: req.user.id } } },
                include: { organization: true, members: { include: { user: { select: VISIBLE_USER_SELECT } } } }
            }),
            getViewerContext(req.user.id),
        ]);
        res.json(comms.map((c: any) => ({
            ...c,
            members: (c.members || []).map((m: any) => ({
                ...m,
                user: m.user ? {
                    id: m.user.id,
                    name: getVisibleUserName(m.user, viewer, 'Member'),
                    publicId: m.user.publicId || null,
                } : null,
            })),
        })));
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

        const [comm, adderUser] = await Promise.all([
            prisma.community.findUnique({ where: { id } }),
            prisma.user.findUnique({ where: { id: req.user.id }, select: VISIBLE_USER_SELECT }),
        ]);
        if (!comm) return res.status(404).json({ error: 'Community not found' });

        const added: string[] = [];
        const alreadyMembers: string[] = [];
        const notFound: string[] = [];
        const processedUserIds = new Set<string>();

        for (const phone of identifiers) {
            const cleanPhone = String(phone || '').replace(/[^0-9+]/g, '');
            if (!cleanPhone) continue;
            const userToAdd = await prisma.user.findFirst({
                where: { phone: cleanPhone }
            });

            if (!userToAdd) {
                notFound.push(phone);
                continue;
            }
            if (processedUserIds.has(userToAdd.id)) {
                continue;
            }
            processedUserIds.add(userToAdd.id);

            const adderName = getVisibleUserName(adderUser, userToAdd, 'A community admin');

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
        const [admins, requesterUser] = await Promise.all([
            prisma.communityMember.findMany({
                where: { communityId: id, role: 'ADMIN' },
                include: { user: true }
            }),
            prisma.user.findUnique({ where: { id: req.user.id }, select: VISIBLE_USER_SELECT }),
        ]);
        await Promise.allSettled(
            admins
                .filter((a: any) => a.user && a.user.id !== req.user.id)
                .map((a: any) => {
                    const requesterName = getVisibleUserName(requesterUser, a.user, 'Someone');
                    return notifyUserAction({
                        userId: a.user.id,
                        userObj: a.user,
                        title: 'New Join Request 🔔',
                        message: `${requesterName} wants to join your community "${comm.name}".`,
                        type: 'JOIN_REQUEST',
                        url: '/account/communities',
                        payload: { communityId: id, requestUserId: req.user.id },
                    });
                })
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
            const [admins, joinerUser] = await Promise.all([
                prisma.communityMember.findMany({
                    where: { communityId: id, role: 'ADMIN' },
                    include: { user: true }
                }),
                prisma.user.findUnique({ where: { id: req.user.id }, select: VISIBLE_USER_SELECT }),
            ]);
            await Promise.allSettled(
                admins
                    .filter((a: any) => a.user && a.user.id !== req.user.id)
                    .map((a: any) => {
                        const joinerName = getVisibleUserName(joinerUser, a.user, 'Someone');
                        return notifyUserAction({
                            userId: a.user.id,
                            userObj: a.user,
                            title: 'New Community Member 👋',
                            message: `${joinerName} joined "${comm.name}" via your invite link.`,
                            type: 'COMMUNITY_ADDED',
                            url: `/account/community/${id}`,
                            payload: { communityId: id, requestUserId: req.user.id },
                        });
                    })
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
        const [adminOf, viewer] = await Promise.all([
            prisma.communityMember.findMany({
                where: { userId: req.user.id, role: 'ADMIN' }
            }),
            getViewerContext(req.user.id),
        ]);
        const communityIds = adminOf.map((m: any) => m.communityId);
        const pending = await prisma.communityMember.findMany({
            where: { communityId: { in: communityIds }, role: 'PENDING' },
            include: { user: { select: VISIBLE_USER_SELECT }, community: true }
        });
        res.json(pending.map((p: any) => ({
            ...p,
            user: p.user ? {
                id: p.user.id,
                name: getVisibleUserName(p.user, viewer, 'User'),
                publicId: p.user.publicId || null,
            } : null,
        })));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// ====== User Public Profile, Report, Block & Mute REST API ======

app.get('/api/users/blocked', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const [blocks, viewer] = await Promise.all([
            prisma.blockedUser.findMany({
                where: { blockerId: userId },
                orderBy: { createdAt: 'desc' },
                include: {
                    blocked: { select: VISIBLE_USER_SELECT },
                },
            }),
            getViewerContext(userId),
        ]);
        res.json(blocks.map((b: any) => ({
            id: b.blockedId,
            displayName: getVisibleUserName(b.blocked, viewer, 'User'),
            publicId: b.blocked?.publicId || null,
            blockedAt: b.createdAt,
        })));
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/users/:userId/profile', authenticateToken, async (req: any, res: any) => {
    try {
        const meId = req.user.id;
        const targetId = String(req.params.userId || '').trim();
        if (!targetId) return res.status(400).json({ error: 'User ID required' });

        const [targetUser, viewer] = await Promise.all([
            prisma.user.findUnique({
                where: { id: targetId },
                select: {
                    ...VISIBLE_USER_SELECT,
                    createdAt: true,
                },
            }),
            getViewerContext(meId),
        ]);
        if (!targetUser) return res.status(404).json({ error: 'User not found' });

        const [itemsReported, itemsRecovered, complaintsFiled, safety, existingReport] = await Promise.all([
            prisma.item.count({ where: { userId: targetId } }),
            prisma.item.count({ where: { userId: targetId, status: 'RECOVERED' } }),
            prisma.complaint.count({ where: { userId: targetId } }),
            getUserSafetyStatus(meId, targetId),
            prisma.userReport.findFirst({ where: { reporterId: meId, reportedUserId: targetId } }),
        ]);

        res.json({
            id: targetUser.id,
            displayName: getVisibleUserName(targetUser, viewer, 'User'),
            publicId: targetUser.publicId || (await ensureUserPublicId(targetUser)),
            showNameToOthers: targetUser.showNameToOthers,
            memberSince: targetUser.createdAt,
            stats: {
                itemsReported,
                itemsRecovered,
                complaintsFiled,
            },
            isBlockedByMe: safety.isBlockedByMe,
            hasBlockedMe: safety.hasBlockedMe,
            muteChat: safety.muteChat,
            muteCalls: safety.muteCalls,
            alreadyReportedByMe: Boolean(existingReport),
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/users/:userId/block', authenticateToken, async (req: any, res: any) => {
    try {
        const meId = req.user.id;
        const targetId = String(req.params.userId || '').trim();
        if (!targetId || targetId === meId) {
            return res.status(400).json({ error: 'Invalid user to block' });
        }
        const targetExists = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
        if (!targetExists) return res.status(404).json({ error: 'User not found' });

        await prisma.blockedUser.upsert({
            where: { blockerId_blockedId: { blockerId: meId, blockedId: targetId } },
            create: { blockerId: meId, blockedId: targetId },
            update: {},
        });
        wsBroadcastToUser(targetId, { type: 'USER_BLOCK_UPDATED', byUserId: meId, targetUserId: targetId, blocked: true });
        res.json({ success: true, blocked: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/users/:userId/block', authenticateToken, async (req: any, res: any) => {
    try {
        const meId = req.user.id;
        const targetId = String(req.params.userId || '').trim();
        await prisma.blockedUser.deleteMany({
            where: { blockerId: meId, blockedId: targetId },
        });
        wsBroadcastToUser(targetId, { type: 'USER_BLOCK_UPDATED', byUserId: meId, targetUserId: targetId, blocked: false });
        res.json({ success: true, blocked: false });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/users/:userId/report', authenticateToken, async (req: any, res: any) => {
    try {
        const meId = req.user.id;
        const targetId = String(req.params.userId || '').trim();
        const { reason, details, contextType, conversationId } = req.body || {};

        if (!targetId || targetId === meId) {
            return res.status(400).json({ error: 'Invalid user to report' });
        }
        if (typeof reason !== 'string' || !reason.trim()) {
            return res.status(400).json({ error: 'Report reason is required' });
        }
        const targetExists = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
        if (!targetExists) return res.status(404).json({ error: 'User not found' });

        const report = await prisma.userReport.create({
            data: {
                reporterId: meId,
                reportedUserId: targetId,
                reason: reason.trim().slice(0, 120),
                details: typeof details === 'string' && details.trim() ? details.trim().slice(0, 1000) : null,
                contextType: typeof contextType === 'string' ? contextType.slice(0, 32) : 'PROFILE',
                conversationId: typeof conversationId === 'string' ? conversationId : null,
            },
        });
        res.json({ success: true, reportId: report.id });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

app.put('/api/users/:userId/mute', authenticateToken, async (req: any, res: any) => {
    try {
        const meId = req.user.id;
        const targetId = String(req.params.userId || '').trim();
        if (!targetId || targetId === meId) {
            return res.status(400).json({ error: 'Invalid target user' });
        }
        const targetExists = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
        if (!targetExists) return res.status(404).json({ error: 'User not found' });

        const existing = await prisma.userMute.findUnique({
            where: { muterId_mutedUserId: { muterId: meId, mutedUserId: targetId } },
        });

        const nextMuteChat = typeof req.body?.muteChat === 'boolean' ? req.body.muteChat : Boolean(existing?.muteChat);
        const nextMuteCalls = typeof req.body?.muteCalls === 'boolean' ? req.body.muteCalls : Boolean(existing?.muteCalls);

        if (!nextMuteChat && !nextMuteCalls) {
            await prisma.userMute.deleteMany({ where: { muterId: meId, mutedUserId: targetId } });
            return res.json({ success: true, muteChat: false, muteCalls: false });
        }

        const saved = await prisma.userMute.upsert({
            where: { muterId_mutedUserId: { muterId: meId, mutedUserId: targetId } },
            create: {
                muterId: meId,
                mutedUserId: targetId,
                muteChat: nextMuteChat,
                muteCalls: nextMuteCalls,
            },
            update: {
                muteChat: nextMuteChat,
                muteCalls: nextMuteCalls,
            },
        });
        res.json({ success: true, muteChat: saved.muteChat, muteCalls: saved.muteCalls });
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
        let [conversation, viewer] = await Promise.all([
            prisma.conversation.findFirst({
                where: {
                    OR: [
                        { initiatorId, recipientId },
                        { initiatorId: recipientId, recipientId: initiatorId }
                    ]
                },
                orderBy: { updatedAt: 'desc' },
                include: {
                    initiator: { select: VISIBLE_USER_SELECT },
                    recipient: { select: VISIBLE_USER_SELECT },
                    messages: { orderBy: { createdAt: 'asc' }, take: 1 }
                }
            }),
            getViewerContext(initiatorId),
        ]);

        if (!conversation) {
            conversation = await prisma.conversation.create({
                data: { initiatorId, recipientId, complaintId: complaintId || null },
                include: {
                    initiator: { select: VISIBLE_USER_SELECT },
                    recipient: { select: VISIBLE_USER_SELECT },
                    messages: { orderBy: { createdAt: 'asc' }, take: 1 }
                }
            });
        } else if (complaintId && conversation.complaintId !== complaintId) {
            conversation = await prisma.conversation.update({
                where: { id: conversation.id },
                data: { complaintId },
                include: {
                    initiator: { select: VISIBLE_USER_SELECT },
                    recipient: { select: VISIBLE_USER_SELECT },
                    messages: { orderBy: { createdAt: 'asc' }, take: 1 }
                }
            });
        }

        res.json({
            ...conversation,
            initiator: { id: conversation.initiator.id, name: getVisibleUserName(conversation.initiator, viewer) },
            recipient: { id: conversation.recipient.id, name: getVisibleUserName(conversation.recipient, viewer) },
        });
    } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Get all conversations for me (grouped 1-per-user, only active threads with messages, optional ?q= search)
app.get('/api/conversations', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const searchQ = typeof req.query?.q === 'string' ? req.query.q.trim() : '';
        const [conversations, viewer] = await Promise.all([
            prisma.conversation.findMany({
                where: {
                    OR: [{ initiatorId: userId }, { recipientId: userId }],
                    messages: { some: {} },
                },
                include: {
                    initiator: { select: VISIBLE_USER_SELECT },
                    recipient: { select: VISIBLE_USER_SELECT },
                    messages: searchQ
                        ? {
                            where: { content: { contains: searchQ, mode: 'insensitive' } },
                            orderBy: { createdAt: 'desc' },
                            take: 1,
                        }
                        : { orderBy: { createdAt: 'desc' }, take: 1 },
                },
                orderBy: { updatedAt: 'desc' }
            }),
            getViewerContext(userId),
        ]);

        // If searching by user name/publicId when no specific message content matched, also include latest message preview
        let latestPreviewMap = new Map<string, any[]>();
        if (searchQ) {
            const lowerQ = searchQ.toLowerCase();
            const convIdsNeedingLatest = conversations
                .filter((c: any) => {
                    const other = c.initiatorId === userId ? c.recipient : c.initiator;
                    const visible = getVisibleUserName(other, viewer, '').toLowerCase();
                    return (!c.messages || c.messages.length === 0) && visible.includes(lowerQ);
                })
                .map((c: any) => c.id);
            if (convIdsNeedingLatest.length > 0) {
                const latestConvs = await prisma.conversation.findMany({
                    where: { id: { in: convIdsNeedingLatest } },
                    include: { messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
                });
                latestPreviewMap = new Map(latestConvs.map((c: any) => [c.id, c.messages]));
            }
        }

        const convIds = conversations.map((c: any) => c.id);
        const [mutes, blocks, unreadGroups] = await Promise.all([
            prisma.userMute.findMany({ where: { muterId: userId } }),
            prisma.blockedUser.findMany({ where: { OR: [{ blockerId: userId }, { blockedId: userId }] } }),
            convIds.length > 0
                ? prisma.message.groupBy({
                    by: ['conversationId'],
                    where: { conversationId: { in: convIds }, senderId: { not: userId }, read: false },
                    _count: { _all: true },
                })
                : Promise.resolve([]),
        ]);
        const muteMap = new Map(mutes.map(m => [m.mutedUserId, m]));
        const blockedByMeSet = new Set(blocks.filter(b => b.blockerId === userId).map(b => b.blockedId));
        const blockedMeSet = new Set(blocks.filter(b => b.blockedId === userId).map(b => b.blockerId));
        const unreadByConv = new Map<string, number>(
            (unreadGroups as any[]).map((g: any) => [g.conversationId, g._count?._all || 0])
        );

        const byOtherUser = new Map<string, any>();
        for (const c of conversations) {
            const otherId = c.initiatorId === userId ? c.recipientId : c.initiatorId;
            const other = c.initiatorId === userId ? c.recipient : c.initiator;
            const otherVisible = getVisibleUserName(other, viewer);
            const matchedMessages = (c.messages && c.messages.length > 0)
                ? c.messages
                : (latestPreviewMap.get(c.id) || []);

            if (searchQ) {
                const lowerQ = searchQ.toLowerCase();
                const nameMatches = otherVisible.toLowerCase().includes(lowerQ);
                const msgMatches = c.messages && c.messages.length > 0;
                if (!nameMatches && !msgMatches) continue;
            }

            const mute = muteMap.get(otherId);
            const convUnread = unreadByConv.get(c.id) || 0;
            const formatted = {
                ...c,
                messages: matchedMessages,
                unreadCount: convUnread,
                otherUserId: otherId,
                muteChat: Boolean(mute?.muteChat),
                muteCalls: Boolean(mute?.muteCalls),
                isBlockedByMe: blockedByMeSet.has(otherId),
                hasBlockedMe: blockedMeSet.has(otherId),
                initiator: { id: c.initiator.id, name: getVisibleUserName(c.initiator, viewer) },
                recipient: { id: c.recipient.id, name: getVisibleUserName(c.recipient, viewer) },
            };
            const existing = byOtherUser.get(otherId);
            if (!existing) {
                byOtherUser.set(otherId, formatted);
            } else {
                existing.unreadCount = (existing.unreadCount || 0) + convUnread;
                const existingAt = existing.messages?.[0]?.createdAt ? new Date(existing.messages[0].createdAt).getTime() : 0;
                const nextAt = formatted.messages?.[0]?.createdAt ? new Date(formatted.messages[0].createdAt).getTime() : 0;
                if (nextAt > existingAt || ((!existing.messages || existing.messages.length === 0) && formatted.messages?.length > 0)) {
                    existing.messages = formatted.messages;
                    existing.updatedAt = formatted.updatedAt;
                }
            }
        }
        res.json(Array.from(byOtherUser.values()));
    } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Get conversation metadata & resolved other participant name (used when opening from push notification)
app.get('/api/conversations/:id', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const [conv, viewer] = await Promise.all([
            prisma.conversation.findFirst({
                where: { id, OR: [{ initiatorId: userId }, { recipientId: userId }] },
                include: {
                    initiator: { select: VISIBLE_USER_SELECT },
                    recipient: { select: VISIBLE_USER_SELECT },
                },
            }),
            getViewerContext(userId),
        ]);
        if (!conv) return res.status(404).json({ error: 'Conversation not found' });
        const other = conv.initiatorId === userId ? conv.recipient : conv.initiator;
        const safety = await getUserSafetyStatus(userId, other.id);
        res.json({
            id: conv.id,
            otherUserId: other.id,
            otherName: getVisibleUserName(other, viewer, 'User'),
            isBlockedByMe: safety.isBlockedByMe,
            hasBlockedMe: safety.hasBlockedMe,
            muteChat: safety.muteChat,
            muteCalls: safety.muteCalls,
        });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Get all messages between the two users in a conversation (merges any older item-split threads)
app.get('/api/conversations/:id/messages', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const [conv, viewer] = await Promise.all([
            prisma.conversation.findFirst({ where: { id, OR: [{ initiatorId: userId }, { recipientId: userId }] } }),
            getViewerContext(userId),
        ]);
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

        await prisma.message.updateMany({
            where: { conversationId: { in: convIds }, senderId: { not: userId }, OR: [{ read: false }, { delivered: false }] },
            data: { delivered: true, read: true }
        });
        wsBroadcastToUser(otherUserId, { type: 'MESSAGES_READ', conversationId: id, readBy: userId });

        const messages = await prisma.message.findMany({
            where: { conversationId: { in: convIds } },
            orderBy: { createdAt: 'asc' },
            include: { sender: { select: VISIBLE_USER_SELECT } }
        });
        res.json(messages.map((m: any) => ({
            ...m,
            sender: m.sender ? { id: m.sender.id, name: getVisibleUserName(m.sender, viewer) } : undefined,
        })));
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

        const otherUserId = conv.initiatorId === userId ? conv.recipientId : conv.initiatorId;
        const safety = await getUserSafetyStatus(userId, otherUserId);
        if (safety.isEitherBlocked) {
            return res.status(403).json({ error: 'Cannot send messages because a user is blocked.' });
        }
        const [recipientMute, recipientUser] = await Promise.all([
            getRecipientMutePrefs(otherUserId, userId),
            prisma.user.findUnique({ where: { id: otherUserId } }),
        ]);
        const hasOpenSocket = hasActiveOnlineSocket(otherUserId);

        const message = await prisma.message.create({
            data: { content, conversationId: id, senderId: userId, delivered: hasOpenSocket },
            include: { sender: { select: VISIBLE_USER_SELECT } }
        });
        await prisma.conversation.update({ where: { id }, data: { updatedAt: new Date() } });

        const senderNameForRecipient = getVisibleUserName(message.sender, recipientUser, 'Someone');
        const senderNameForSelf = getVisibleUserName(message.sender, { id: userId }, 'You');
        wsBroadcastToUser(otherUserId, {
            type: 'CHAT_MESSAGE',
            conversationId: id,
            messageId: message.id,
            content,
            senderId: userId,
            senderName: senderNameForRecipient,
            createdAt: message.createdAt,
            delivered: hasOpenSocket,
            read: false,
            mutedChat: recipientMute.muteChat,
        });
        const viewingThisChat = isUserActivelyViewingChat(otherUserId, id, userId);
        if (!recipientMute.muteChat && !viewingThisChat) {
            const pushPreview = summarizeChatMessageContent(content, 100);
            try {
                await prisma.notification.create({
                    data: {
                        userId: otherUserId,
                        title: `New message from ${senderNameForRecipient}`,
                        message: summarizeChatMessageContent(content, 80),
                        type: 'CHAT_MESSAGE',
                        payload: JSON.stringify({
                            conversationId: id,
                            senderId: userId,
                            senderName: senderNameForRecipient,
                            url: `/chat/${id}?otherName=${encodeURIComponent(senderNameForRecipient)}`,
                        }),
                    },
                });
            } catch {}
            if (recipientUser) {
                await sendPushToUser(
                    recipientUser,
                    `New message from ${senderNameForRecipient}`,
                    pushPreview,
                    {
                        url: `/chat/${id}?otherName=${encodeURIComponent(senderNameForRecipient)}`,
                        type: 'CHAT_MESSAGE',
                        conversationId: id,
                        senderId: userId,
                        senderName: senderNameForRecipient,
                        messageId: message.id,
                    },
                    { dedupeKey: `chat:${message.id}` }
                );
            }
        }

        res.json({
            ...message,
            delivered: hasOpenSocket,
            sender: message.sender ? { id: message.sender.id, name: senderNameForSelf } : undefined,
        });
    } catch (e: any) { res.status(500).json({ error: e.message }); }
});

// Delete a conversation (clears all messages between the participants while retaining call history records)
app.delete('/api/conversations/:id', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const conv = await prisma.conversation.findFirst({
            where: { id, OR: [{ initiatorId: userId }, { recipientId: userId }] },
        });
        if (!conv) return res.status(404).json({ error: 'Conversation not found' });

        const otherUserId = conv.initiatorId === userId ? conv.recipientId : conv.initiatorId;
        const siblingConvs = await prisma.conversation.findMany({
            where: {
                OR: [
                    { initiatorId: userId, recipientId: otherUserId },
                    { initiatorId: otherUserId, recipientId: userId },
                ],
            },
            select: { id: true },
        });
        const convIds = siblingConvs.map(c => c.id);
        await prisma.message.deleteMany({ where: { conversationId: { in: convIds } } });
        res.json({ success: true });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Delete a single message on long-press
app.delete('/api/messages/:id', authenticateToken, async (req: any, res: any) => {
    try {
        const userId = req.user.id;
        const { id } = req.params;
        const msg = await prisma.message.findUnique({
            where: { id },
            include: { conversation: true },
        });
        if (!msg) return res.status(404).json({ error: 'Message not found' });

        const conv = msg.conversation;
        const isParticipant = conv && (conv.initiatorId === userId || conv.recipientId === userId);
        if (!isParticipant) {
            return res.status(403).json({ error: 'Not authorized to delete this message' });
        }

        await prisma.message.delete({ where: { id } });
        const otherUserId = conv.initiatorId === userId ? conv.recipientId : conv.initiatorId;
        wsBroadcastToUser(otherUserId, {
            type: 'MESSAGE_DELETED',
            conversationId: msg.conversationId,
            messageId: id,
        });
        res.json({ success: true, messageId: id });
    } catch (e: any) {
        res.status(500).json({ error: e.message });
    }
});

// Start server after all routes are registered
httpServer.listen(port, () => {
    console.log(`Server running at http://localhost:${port}`);
    console.log(`WebSocket server running at ws://localhost:${port}/ws`);
});

