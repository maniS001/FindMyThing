/**
 * Singleton registry holding active WebRTC peer connections & media streams
 * so calls survive screen minimization (router.back -> ActiveCallBanner -> return)
 * without resetting the timer or leaking duplicate/zombie audio connections.
 */
export interface WebRTCSessionRecord {
    pc: any;
    localStream: any | null;
    remoteStream?: any | null;
    callRequestId?: string;
}

class WebRTCSessionManager {
    private sessions = new Map<string, WebRTCSessionRecord>();

    getSession(conversationId: string): WebRTCSessionRecord | undefined {
        const rec = this.sessions.get(conversationId);
        if (!rec || !rec.pc) return undefined;
        const state = rec.pc.connectionState || rec.pc.iceConnectionState;
        if (state === 'closed') {
            this.sessions.delete(conversationId);
            return undefined;
        }
        return rec;
    }

    setSession(conversationId: string, record: WebRTCSessionRecord) {
        const prev = this.sessions.get(conversationId);
        if (prev && prev.pc !== record.pc) {
            this.stopRecord(prev);
        }
        this.sessions.set(conversationId, record);
    }

    updateLocalStream(conversationId: string, stream: any) {
        const rec = this.sessions.get(conversationId);
        if (rec) rec.localStream = stream;
    }

    updateRemoteStream(conversationId: string, stream: any) {
        const rec = this.sessions.get(conversationId);
        if (rec) rec.remoteStream = stream;
    }

    private stopRecord(rec: WebRTCSessionRecord) {
        try {
            rec.localStream?.getTracks?.().forEach((t: any) => {
                try { t.stop(); } catch {}
            });
        } catch {}
        try {
            rec.remoteStream?.getTracks?.().forEach((t: any) => {
                try { t.stop(); } catch {}
            });
        } catch {}
        try {
            rec.pc?.getSenders?.().forEach((s: any) => {
                try { s.track?.stop(); } catch {}
            });
            rec.pc?.getReceivers?.().forEach((r: any) => {
                try { r.track?.stop(); } catch {}
            });
        } catch {}
        try {
            rec.pc?.close?.();
        } catch {}
    }

    endSession(conversationId?: string) {
        if (conversationId) {
            const rec = this.sessions.get(conversationId);
            if (rec) {
                this.stopRecord(rec);
                this.sessions.delete(conversationId);
            }
        } else {
            this.sessions.forEach((rec) => this.stopRecord(rec));
            this.sessions.clear();
        }

        if (typeof document !== 'undefined') {
            const player = document.getElementById('findmything-call-audio') as HTMLAudioElement | null;
            if (player) {
                player.srcObject = null;
                player.remove();
            }
        }
    }
}

export const webrtcSession = new WebRTCSessionManager();
export default webrtcSession;
