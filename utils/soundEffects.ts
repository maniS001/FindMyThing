// Common Sound Effects Service for Web (HTMLAudio + WebAudio) & Native App (expo-audio)
import { Platform } from 'react-native';
import callNotificationBridge, { AudioOutputOption, AudioRouteType } from './callNotificationBridge';

let expoAudioModule: any = null;
if (Platform.OS !== 'web') {
    try {
        expoAudioModule = require('expo-audio');
    } catch (e) {
        console.warn('[SoundEffects] expo-audio unavailable:', e);
    }
}

const nativeRingbackAsset = Platform.OS !== 'web' ? require('../assets/sounds/ringback.wav') : null;
const nativeRingtoneAsset = Platform.OS !== 'web' ? require('../assets/sounds/ringtone.wav') : null;

class SoundEffectsService {
    private audioCtx: AudioContext | null = null;
    private ringbackAudio: HTMLAudioElement | null = null;
    private ringtoneAudio: HTMLAudioElement | null = null;
    private nativeRingbackPlayer: any = null;
    private nativeRingtonePlayer: any = null;
    private isRingbackPlaying = false;
    private isRingtonePlaying = false;
    private ringbackTimer: any = null;
    private ringtoneTimer: any = null;
    private speakerOn = false;
    private playGen = 0;

    constructor() {
        if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
            // One-time gesture listener to unlock AudioContext & HTMLAudio on mobile browsers
            const unlock = () => {
                this.unlockAudio();
                document.removeEventListener('touchstart', unlock, true);
                document.removeEventListener('touchend', unlock, true);
                document.removeEventListener('click', unlock, true);
            };
            document.addEventListener('touchstart', unlock, true);
            document.addEventListener('touchend', unlock, true);
            document.addEventListener('click', unlock, true);
        }
    }

    /**
     * Proactively unlocks audio on the first user interaction (Web)
     */
    unlockAudio() {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;

        try {
            const ctx = this.getAudioContext();
            if (ctx && ctx.state === 'suspended') {
                ctx.resume().catch(() => {});
            }
        } catch {}

        try {
            if (typeof Audio !== 'undefined') {
                if (!this.ringbackAudio) {
                    this.ringbackAudio = new Audio('/sounds/ringback.wav');
                    this.ringbackAudio.loop = true;
                    this.ringbackAudio.preload = 'auto';
                }
                if (!this.ringtoneAudio) {
                    this.ringtoneAudio = new Audio('/sounds/ringtone.wav');
                    this.ringtoneAudio.loop = true;
                    this.ringtoneAudio.preload = 'auto';
                }
            }
        } catch {}
    }

    /**
     * Prepare Android AudioManager for duplex WebRTC voice BEFORE getUserMedia starts.
     * Never call expo-audio setAudioModeAsync during an active WebRTC call, as expo-audio
     * switches AudioManager to MODE_NORMAL when routing to speaker.
     */
    async prepareForVoiceCall(route: AudioRouteType | boolean = 'auto'): Promise<string> {
        const targetRoute: AudioRouteType = typeof route === 'boolean' ? (route ? 'speaker' : 'auto') : route;
        this.speakerOn = targetRoute === 'speaker';
        this.playGen++;
        this.stopRingback();
        this.stopRingtone();
        callNotificationBridge.dismissIncomingCall();

        if (Platform.OS !== 'web') {
            try {
                await expoAudioModule?.setIsAudioActiveAsync?.(false);
            } catch {}
            const resolved = await callNotificationBridge.setAudioOutput(targetRoute);
            this.speakerOn = resolved === 'speaker';
            return resolved;
        }
        return 'speaker';
    }

    async getAudioOutputs(): Promise<AudioOutputOption[]> {
        if (Platform.OS === 'web') return [];
        return callNotificationBridge.getAudioOutputs();
    }

    async setAudioOutput(route: AudioRouteType): Promise<string> {
        this.speakerOn = route === 'speaker';
        if (Platform.OS !== 'web') {
            const resolved = await callNotificationBridge.setAudioOutput(route);
            this.speakerOn = resolved === 'speaker';
            return resolved;
        }
        return 'speaker';
    }

    resetAudioRouting() {
        this.speakerOn = false;
        if (Platform.OS !== 'web') {
            callNotificationBridge.resetAudioRouting();
        }
    }

    async setSpeaker(enabled: boolean) {
        await this.setAudioOutput(enabled ? 'speaker' : 'earpiece');
    }

    private getAudioContext(): AudioContext | null {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
        if (!this.audioCtx) {
            const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
            if (AudioContextClass) {
                this.audioCtx = new AudioContextClass();
            }
        }
        return this.audioCtx;
    }

    /**
     * Start playing common telephone ringback tone for caller side (Native + Web)
     */
    async startRingback() {
        if (this.isRingbackPlaying) return;
        this.stopAll();
        const gen = ++this.playGen;
        this.isRingbackPlaying = true;

        // Native Mobile App: use Android native ringback (USAGE_VOICE_COMMUNICATION_SIGNALLING) so expo-audio never resets AudioManager.MODE_IN_COMMUNICATION
        if (Platform.OS !== 'web') {
            if (Platform.OS === 'android' && callNotificationBridge.startInAppRingback()) {
                return;
            }
            if (expoAudioModule?.createAudioPlayer && nativeRingbackAsset) {
                try {
                    try { await expoAudioModule.setIsAudioActiveAsync?.(true); } catch {}
                    if (expoAudioModule.setAudioModeAsync) {
                        await expoAudioModule.setAudioModeAsync({
                            playsInSilentMode: true,
                            allowsRecording: true,
                            interruptionMode: 'mixWithOthers',
                            shouldPlayInBackground: true,
                            shouldRouteThroughEarpiece: !this.speakerOn,
                        });
                    }
                    if (gen !== this.playGen || !this.isRingbackPlaying) return;
                    if (!this.nativeRingbackPlayer) {
                        this.nativeRingbackPlayer = expoAudioModule.createAudioPlayer(nativeRingbackAsset);
                    }
                    this.nativeRingbackPlayer.loop = true;
                    this.nativeRingbackPlayer.volume = 0.8;
                    await this.nativeRingbackPlayer.seekTo(0).catch(() => {});
                    if (gen !== this.playGen || !this.isRingbackPlaying) return;
                    this.nativeRingbackPlayer.play();
                    console.log('[SoundEffects] Native ringback started');
                } catch (err) {
                    console.warn('[SoundEffects] Native ringback failed:', err);
                }
            }
            return;
        }

        // Web via HTML5 Audio + WebAudio fallback
        if (typeof window !== 'undefined' && typeof Audio !== 'undefined') {
            try {
                if (!this.ringbackAudio) {
                    this.ringbackAudio = new Audio('/sounds/ringback.wav');
                    this.ringbackAudio.loop = true;
                }
                this.ringbackAudio.currentTime = 0;
                const playPromise = this.ringbackAudio.play();
                if (playPromise !== undefined) {
                    playPromise.catch(err => {
                        console.warn('[SoundEffects] HTMLAudio ringback blocked, falling back to WebAudio synth:', err);
                        this.playRingbackSynth();
                    });
                }
                return;
            } catch {}
        }

        this.playRingbackSynth();
    }

    private async playRingbackSynth() {
        const ctx = this.getAudioContext();
        if (!ctx) return;

        try {
            if (ctx.state === 'suspended') {
                await ctx.resume();
            }
        } catch {}

        const playTone = () => {
            if (!this.isRingbackPlaying) return;
            try {
                const now = ctx.currentTime;
                const osc1 = ctx.createOscillator();
                const osc2 = ctx.createOscillator();
                const gain = ctx.createGain();

                osc1.type = 'sine';
                osc2.type = 'sine';
                osc1.frequency.setValueAtTime(440, now);
                osc2.frequency.setValueAtTime(480, now);

                gain.gain.setValueAtTime(0, now);
                gain.gain.linearRampToValueAtTime(0.15, now + 0.05);
                gain.gain.setValueAtTime(0.15, now + 1.8);
                gain.gain.linearRampToValueAtTime(0, now + 2.0);

                osc1.connect(gain);
                osc2.connect(gain);
                gain.connect(ctx.destination);

                osc1.start(now);
                osc2.start(now);
                osc1.stop(now + 2.0);
                osc2.stop(now + 2.0);
            } catch (err) {
                console.warn('[SoundEffects] Synth error:', err);
            }
        };

        playTone();
        this.ringbackTimer = setInterval(playTone, 4000);
    }

    stopRingback() {
        this.playGen++;
        this.isRingbackPlaying = false;
        if (Platform.OS === 'android') {
            callNotificationBridge.stopInAppRingback();
        }
        if (this.nativeRingbackPlayer) {
            try {
                this.nativeRingbackPlayer.pause();
                this.nativeRingbackPlayer.seekTo(0).catch(() => {});
            } catch {}
        }
        if (this.ringbackAudio) {
            try {
                this.ringbackAudio.pause();
                this.ringbackAudio.currentTime = 0;
            } catch {}
        }
        if (this.ringbackTimer) {
            clearInterval(this.ringbackTimer);
            this.ringbackTimer = null;
        }
    }

    /**
     * Start playing common incoming call ringtone for receiver side (Native + Web)
     */
    async startRingtone() {
        if (this.isRingtonePlaying) return;
        this.stopAll();
        const gen = ++this.playGen;
        this.isRingtonePlaying = true;

        // Native Mobile App: prefer Android's native ringtone/vibrator stream so it rings even if media volume is muted
        if (Platform.OS !== 'web') {
            if (Platform.OS === 'android' && callNotificationBridge.startInAppRingtone()) {
                return;
            }
            if (expoAudioModule?.createAudioPlayer && nativeRingtoneAsset) {
                try {
                    try { await expoAudioModule.setIsAudioActiveAsync?.(true); } catch {}
                    if (expoAudioModule.setAudioModeAsync) {
                        await expoAudioModule.setAudioModeAsync({
                            playsInSilentMode: true,
                            allowsRecording: true,
                            interruptionMode: 'mixWithOthers',
                            shouldPlayInBackground: true,
                            shouldRouteThroughEarpiece: false,
                        });
                    }
                    if (gen !== this.playGen || !this.isRingtonePlaying) return;
                    if (!this.nativeRingtonePlayer) {
                        this.nativeRingtonePlayer = expoAudioModule.createAudioPlayer(nativeRingtoneAsset);
                    }
                    this.nativeRingtonePlayer.loop = true;
                    this.nativeRingtonePlayer.volume = 1.0;
                    try {
                        await Promise.resolve(this.nativeRingtonePlayer.seekTo(0));
                    } catch {}
                    if (gen !== this.playGen || !this.isRingtonePlaying) return;
                    this.nativeRingtonePlayer.play();
                    console.log('[SoundEffects] Native ringtone started');
                } catch (err) {
                    console.warn('[SoundEffects] Native ringtone failed:', err);
                }
            }
            return;
        }

        // Web via HTML5 Audio + WebAudio fallback
        if (typeof window !== 'undefined' && typeof Audio !== 'undefined') {
            try {
                if (!this.ringtoneAudio) {
                    this.ringtoneAudio = new Audio('/sounds/ringtone.wav');
                    this.ringtoneAudio.loop = true;
                }
                this.ringtoneAudio.currentTime = 0;
                const playPromise = this.ringtoneAudio.play();
                if (playPromise !== undefined) {
                    playPromise.catch(err => {
                        console.warn('[SoundEffects] HTMLAudio ringtone blocked, falling back to WebAudio synth:', err);
                        this.playRingtoneSynth();
                    });
                }
                return;
            } catch {}
        }

        this.playRingtoneSynth();
    }

    private async playRingtoneSynth() {
        const ctx = this.getAudioContext();
        if (!ctx) return;

        try {
            if (ctx.state === 'suspended') {
                await ctx.resume();
            }
        } catch {}

        const notes = [
            { freq: 523.25, time: 0.0, dur: 0.2 },
            { freq: 659.25, time: 0.2, dur: 0.2 },
            { freq: 783.99, time: 0.4, dur: 0.2 },
            { freq: 987.77, time: 0.6, dur: 0.28 },
            { freq: 1046.50, time: 0.9, dur: 0.45 },
            { freq: 783.99, time: 1.45, dur: 0.2 },
            { freq: 1046.50, time: 1.65, dur: 0.55 },
        ];

        const playMelody = () => {
            if (!this.isRingtonePlaying) return;
            try {
                const baseTime = ctx.currentTime;
                notes.forEach(({ freq, time, dur }) => {
                    if (!this.isRingtonePlaying) return;
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();

                    osc.type = 'triangle';
                    osc.frequency.setValueAtTime(freq, baseTime + time);

                    gain.gain.setValueAtTime(0, baseTime + time);
                    gain.gain.linearRampToValueAtTime(0.25, baseTime + time + 0.02);
                    gain.gain.exponentialRampToValueAtTime(0.001, baseTime + time + dur);

                    osc.connect(gain);
                    gain.connect(ctx.destination);

                    osc.start(baseTime + time);
                    osc.stop(baseTime + time + dur + 0.05);
                });
            } catch (err) {
                console.warn('[SoundEffects] Synth ringtone error:', err);
            }
        };

        playMelody();
        this.ringtoneTimer = setInterval(playMelody, 2800);
    }

    stopRingtone() {
        this.playGen++;
        this.isRingtonePlaying = false;
        if (Platform.OS === 'android') {
            callNotificationBridge.stopInAppRingtone();
        }
        if (this.nativeRingtonePlayer) {
            try {
                this.nativeRingtonePlayer.pause();
                this.nativeRingtonePlayer.seekTo(0).catch(() => {});
            } catch {}
        }
        if (this.ringtoneAudio) {
            try {
                this.ringtoneAudio.pause();
                this.ringtoneAudio.currentTime = 0;
            } catch {}
        }
        if (this.ringtoneTimer) {
            clearInterval(this.ringtoneTimer);
            this.ringtoneTimer = null;
        }
    }

    stopAll() {
        this.playGen++;
        this.stopRingback();
        this.stopRingtone();
    }
}

export const soundEffects = new SoundEffectsService();
export default soundEffects;
