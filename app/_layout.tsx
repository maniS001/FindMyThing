import { DarkTheme, DefaultTheme, ThemeProvider as NavigationThemeProvider } from '@react-navigation/native';
import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  useFonts,
} from '@expo-google-fonts/plus-jakarta-sans';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { Stack, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, View } from 'react-native';
import 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { applyGlobalTypography } from '../utils/setupTypography';

import ActiveCallBanner from '../components/ActiveCallBanner';
import Header from '../components/Header';
import IncomingCallModal from '../components/IncomingCallModal';
import PostCallFeedbackModal from '../components/PostCallFeedbackModal';
import { API_URL } from '../constants/api';
import { AuthProvider, useAuth } from '../contexts/AuthContext';
import { CallProvider, useCall } from '../contexts/CallContext';
import { ThemeProvider, useTheme } from '../contexts/ThemeContext';
import chatService from '../services/chatService';
import activeChatTracker from '../utils/activeChatTracker';
import { initializeMobileAds } from '../utils/adMobService';
import callNotificationBridge from '../utils/callNotificationBridge';
import { formatChatMessagePreview } from '../utils/chatMessagePayload';
import { registerForPushNotificationsAsync, registerPushTokensAsync } from '../utils/pushNotifications';
import { syncDeviceContactsToServer } from '../utils/contactsSync';
import soundEffects from '../utils/soundEffects';

// Configure foreground notification handler (suppresses banners/sounds when viewing that same active chat)
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data: any = notification?.request?.content?.data || {};
    if (
      data?.type === 'CHAT_MESSAGE' &&
      activeChatTracker.isCurrentlyViewingChat(data.conversationId, data.senderId)
    ) {
      return {
        shouldShowAlert: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
        shouldShowBanner: false,
        shouldShowList: false,
      };
    }
    return {
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
      shouldShowBanner: true,
      shouldShowList: true,
    };
  },
});

function RootLayoutContent() {
  const { theme, colors } = useTheme();
  const pathname = usePathname();
  const router = useRouter();

  const [expoPushToken, setExpoPushToken] = useState('');
  const lastNotificationResponse = Notifications.useLastNotificationResponse();
  const notificationListener = useRef<Notifications.Subscription | null>(null);
  const responseListener = useRef<Notifications.Subscription | null>(null);
  const handledResponseIdRef = useRef<string | null>(null);
  const seenWsNotifKeysRef = useRef<Map<string, number>>(new Map());

  const { user, token: authToken, isLoading: authLoading } = useAuth();
  const { pendingCallFeedback, clearPendingCallFeedback } = useCall();
  const [globalFeedbackSaving, setGlobalFeedbackSaving] = useState(false);
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  // Route or handle notification response (works for both cold-start closed app and background resume)
  const handleNotificationResponse = useCallback(async (response: Notifications.NotificationResponse) => {
    try {
      const reqId = response.notification.request.identifier;
      const actionId = response.actionIdentifier;
      const dedupeKey = `${reqId}:${actionId}`;
      if (handledResponseIdRef.current === dedupeKey) return;
      handledResponseIdRef.current = dedupeKey;

      const data: any = response.notification.request.content.data || {};

      if (actionId === 'decline_call' && data.conversationId) {
        soundEffects.stopRingtone();
        chatService.rejectCall(data.conversationId);
        const token = await AsyncStorage.getItem('token');
        if (token && data.callRequestId) {
          await fetch(`${API_URL}/calls/${data.callRequestId}/reject`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          }).catch(() => {});
        }
        return;
      }

      if (data.type === 'INCOMING_CALL' && data.conversationId) {
        soundEffects.stopRingtone();
        callNotificationBridge.markCallAnswered(data.callRequestId ? String(data.callRequestId) : '');
        callNotificationBridge.dismissIncomingCall();
        if (pathnameRef.current.startsWith(`/call/${data.conversationId}`)) {
          return;
        }
        (router as any).push({
          pathname: '/call/[conversationId]',
          params: {
            conversationId: String(data.conversationId),
            otherName: String(data.senderName || 'Caller'),
            isInitiator: 'false',
            callRequestId: data.callRequestId ? String(data.callRequestId) : '',
            autoAccept: actionId === 'answer_call' ? 'true' : 'false',
          },
        });
        return;
      }

      if (typeof data.url === 'string' && data.url.length > 0) {
        router.push(data.url as never);
      }
    } catch (err) {
      console.warn('Error handling notification response:', err);
    }
  }, [router]);

  useEffect(() => {
    if (lastNotificationResponse) {
      handleNotificationResponse(lastNotificationResponse);
    }
  }, [lastNotificationResponse, handleNotificationResponse]);

  // Helper to obtain device GPS on both Native & Web cleanly
  const fetchCurrentCoords = useCallback(async (): Promise<{ latitude?: number; longitude?: number }> => {
    try {
      if (Platform.OS === 'web') {
        if (typeof navigator !== 'undefined' && navigator.geolocation) {
          return await new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition(
              (pos) => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
              () => resolve({}),
              { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
            );
          });
        }
        return {};
      }

      const { status: existing } = await Location.getForegroundPermissionsAsync();
      let finalStatus = existing;
      if (existing !== 'granted') {
        const req = await Location.requestForegroundPermissionsAsync();
        finalStatus = req.status;
      }
      if (finalStatus === 'granted') {
        let loc = null;
        try {
          loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        } catch {
          loc = await Location.getLastKnownPositionAsync({});
        }
        if (loc) {
          return { latitude: loc.coords.latitude, longitude: loc.coords.longitude };
        }
      }
    } catch (locErr) {
      console.warn('Location fetch failed:', locErr);
    }
    return {};
  }, []);

  // Sync push token & current GPS whenever authToken changes or app resumes foreground
  const syncPushTokenAndLocation = useCallback(async (tokenStr: string) => {
    try {
      const { expoToken: freshExpoToken, deviceToken: freshDeviceToken } = await registerPushTokensAsync();
      let pushToken = freshExpoToken || expoPushToken || (await AsyncStorage.getItem('expoPushToken')) || '';
      let devicePushToken = freshDeviceToken || (await AsyncStorage.getItem('fcmDeviceToken')) || '';
      if (freshExpoToken && freshExpoToken !== expoPushToken) {
        setExpoPushToken(freshExpoToken);
        await AsyncStorage.setItem('expoPushToken', freshExpoToken);
      }
      if (freshDeviceToken) {
        await AsyncStorage.setItem('fcmDeviceToken', freshDeviceToken);
      }

      const { latitude, longitude } = await fetchCurrentCoords();

      if (pushToken || devicePushToken || (latitude !== undefined && longitude !== undefined)) {
        await fetch(`${API_URL}/auth/update-push-token`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenStr}`,
          },
          body: JSON.stringify({
            ...(pushToken ? { pushToken } : {}),
            ...(devicePushToken ? { devicePushToken } : {}),
            ...(latitude !== undefined && longitude !== undefined ? { latitude, longitude } : {}),
          }),
        });
        console.log('[Sync] Push token / GPS synced to backend');
      }
    } catch (e) {
      console.warn('[Sync] Failed to sync push token & location:', e);
    }
  }, [expoPushToken, fetchCurrentCoords]);

  // Connect WebSocket, sync native call auth, & sync token + location when authenticated
  useEffect(() => {
    if (authLoading) return;
    if (!authToken) {
      chatService.disconnect();
      callNotificationBridge.clearAuthContext();
      return;
    }
    callNotificationBridge.saveAuthContext(API_URL, authToken);
    if (Platform.OS !== 'web') {
      callNotificationBridge.setAppInForeground(AppState.currentState === 'active');
    }
    chatService.connect();
    syncPushTokenAndLocation(authToken);
    const initialContactsTimer = setTimeout(() => {
      syncDeviceContactsToServer(authToken, { requestPermission: true });
    }, 5000);

    let resumeContactsTimer: ReturnType<typeof setTimeout> | null = null;
    let sub: any = null;
    if (Platform.OS !== 'web') {
      activeChatTracker.setAppForeground(AppState.currentState === 'active');
      sub = AppState.addEventListener('change', (state) => {
        const isActive = state === 'active';
        activeChatTracker.setAppForeground(isActive);
        callNotificationBridge.setAppInForeground(isActive);
        if (isActive) {
          chatService.connect();
          syncPushTokenAndLocation(authToken);
          if (resumeContactsTimer) clearTimeout(resumeContactsTimer);
          resumeContactsTimer = setTimeout(() => {
            syncDeviceContactsToServer(authToken, { requestPermission: false });
          }, 4000);
        } else {
          if (resumeContactsTimer) clearTimeout(resumeContactsTimer);
          chatService.setActiveChat(null);
        }
      });
    }
    return () => {
      clearTimeout(initialContactsTimer);
      if (resumeContactsTimer) clearTimeout(resumeContactsTimer);
      if (Platform.OS !== 'web') {
        activeChatTracker.setAppForeground(false);
        callNotificationBridge.setAppInForeground(false);
      }
      sub?.remove?.();
    };
  }, [authToken, authLoading, syncPushTokenAndLocation]);

  // Global message & alert notification listener via WebSocket (Web uses browser Notification; Native uses FCM/Expo push without scheduling duplicate local banners)
  useEffect(() => {
    const hasNativePushChannel = async (): Promise<boolean> => {
      if (Platform.OS === 'web') return false;
      try {
        const [fcmTok, expTok] = await Promise.all([
          AsyncStorage.getItem('fcmDeviceToken'),
          AsyncStorage.getItem('expoPushToken'),
        ]);
        return Boolean(fcmTok || expTok || expoPushToken);
      } catch {
        return Boolean(expoPushToken);
      }
    };

    const isDuplicateWsNotification = (key: string): boolean => {
      const now = Date.now();
      const map = seenWsNotifKeysRef.current;
      const prev = map.get(key);
      if (prev && now - prev < 60000) return true;
      map.set(key, now);
      if (map.size > 100) {
        for (const [k, ts] of map.entries()) {
          if (now - ts > 60000) map.delete(k);
        }
      }
      return false;
    };

    const showLocalOrBrowserNotification = async (title: string, body: string, data: any, dedupeKey?: string) => {
      if (dedupeKey && isDuplicateWsNotification(dedupeKey)) return;

      if (Platform.OS === 'web') {
        try {
          if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
            const notif = new Notification(title, { body, icon: '/icon.png', ...(dedupeKey ? { tag: dedupeKey } : {}) });
            notif.onclick = () => {
              window.focus();
              if (data?.url) router.push(data.url);
            };
          }
        } catch {}
        return;
      }

      if (await hasNativePushChannel()) {
        // Native FCM / Expo Push already displays foreground and background system notifications
        return;
      }

      try {
        await Notifications.scheduleNotificationAsync({
          ...(dedupeKey ? { identifier: dedupeKey } : {}),
          content: {
            title,
            body,
            data,
            sound: 'default',
            priority: Notifications.AndroidNotificationPriority.HIGH,
          },
          trigger: Platform.OS === 'android' ? { channelId: 'alerts_v3' } : null,
        });
      } catch (err) {
        console.warn('Failed to display local notification:', err);
      }
    };

    const handleIncomingMessage = async (payload: any) => {
      if (!payload || payload.senderId === user?.id) return;
      if (payload.mutedChat) return;
      if (activeChatTracker.isCurrentlyViewingChat(payload.conversationId, payload.senderId)) return;
      const currentChatId = pathname.startsWith('/chat/') ? pathname.replace('/chat/', '').split('/')[0] : null;
      if (currentChatId && currentChatId === payload.conversationId) return;

      const senderLabel = payload.senderName || 'User';
      const msgPreview = payload.content ? formatChatMessagePreview(payload.content) : 'Sent you a message';
      const key = payload.messageId ? `chat:${payload.messageId}` : undefined;
      await showLocalOrBrowserNotification(
        `New message from ${senderLabel}`,
        msgPreview,
        {
          url: `/chat/${payload.conversationId}?otherName=${encodeURIComponent(senderLabel)}`,
          conversationId: payload.conversationId,
          senderId: payload.senderId,
          senderName: senderLabel,
          type: 'CHAT_MESSAGE',
        },
        key
      );
    };

    const handleNewNotification = async (payload: any) => {
      if (!payload) return;
      const key = payload.notificationId
        ? `notif:${payload.notificationId}`
        : `${payload.notificationType || ''}:${payload.title || ''}:${payload.message || ''}`;
      await showLocalOrBrowserNotification(
        payload.title || 'New Alert',
        payload.message || 'Tap to view details',
        { url: payload.url || '/notifications' },
        key
      );
    };

    const checkMissedCallsOnReconnect = async () => {
      if (!authToken) return;
      try {
        const res = await fetch(`${API_URL}/calls/missed-unseen`, {
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        const list = Array.isArray(data?.missedCalls) ? data.missedCalls : [];
        for (const mc of list) {
          const key = mc.callRequestId ? `missed:${mc.callRequestId}` : undefined;
          await showLocalOrBrowserNotification(
            mc.title || `Missed call from ${mc.senderName || 'Someone'}`,
            mc.message || 'Tap to view call history and call or message back.',
            { url: '/calls', type: 'MISSED_CALL', conversationId: mc.conversationId, callRequestId: mc.callRequestId },
            key
          );
        }
      } catch {}
    };

    const handleWsAuthOk = () => {
      checkMissedCallsOnReconnect();
    };

    chatService.on('CHAT_MESSAGE', handleIncomingMessage);
    chatService.on('NEW_NOTIFICATION', handleNewNotification);
    chatService.on('AUTH_OK', handleWsAuthOk);
    if (authToken) {
      checkMissedCallsOnReconnect();
    }
    return () => {
      chatService.off('CHAT_MESSAGE', handleIncomingMessage);
      chatService.off('NEW_NOTIFICATION', handleNewNotification);
      chatService.off('AUTH_OK', handleWsAuthOk);
    };
  }, [pathname, user?.id, authToken, expoPushToken, router]);

  // Register push notifications, initialize Mobile Ads SDK, & notification listeners once on mount
  useEffect(() => {
    const adsTimer = setTimeout(() => {
      initializeMobileAds();
    }, 2500);
    registerForPushNotificationsAsync().then(async (pushToken) => {
      if (pushToken) {
        setExpoPushToken(pushToken);
        await AsyncStorage.setItem('expoPushToken', pushToken);
      }
    });

    notificationListener.current = Notifications.addNotificationReceivedListener((_notif) => {
      // CallNotificationHelper manages native background ringing; IncomingCallModal manages foreground ringing cleanly without double audio.
    });

    responseListener.current = Notifications.addNotificationResponseReceivedListener((response) => {
      handleNotificationResponse(response);
    });

    return () => {
      clearTimeout(adsTimer);
      if (notificationListener.current) {
        Notifications.removeNotificationSubscription(notificationListener.current);
      }
      if (responseListener.current) {
        Notifications.removeNotificationSubscription(responseListener.current);
      }
    };
  }, [handleNotificationResponse]);

  const baseTheme = theme === 'dark' ? DarkTheme : DefaultTheme;
  const rootBackground = colors.background;
  const navigationTheme = {
    ...baseTheme,
    colors: {
      ...baseTheme.colors,
      background: rootBackground,
    },
  };

  return (
    <NavigationThemeProvider value={navigationTheme}>
      <SafeAreaProvider>
        <StatusBar style={theme === 'dark' ? 'light' : 'dark'} backgroundColor={colors.background} />
        <View style={{ flex: 1, backgroundColor: rootBackground }}>
          <>
            <Stack
              screenOptions={{
                headerShown: true,
                header: () => <Header forceShow />,
                contentStyle: { backgroundColor: rootBackground, width: '100%' }
              }}
            >
              <Stack.Screen name="index" />
              <Stack.Screen name="map" options={{ headerShown: false }} />
              <Stack.Screen name="auth/login" options={{ headerShown: false }} />
              <Stack.Screen name="onboarding" options={{ headerShown: false }} />
              <Stack.Screen name="victim/search" />
              <Stack.Screen name="victim/results" />
              <Stack.Screen name="victim/claim/[id]" />
              <Stack.Screen name="founder/report" />
              <Stack.Screen name="founder/complaints" options={{ headerShown: false, contentStyle: { maxWidth: '100%', width: '100%' } }} />
              <Stack.Screen name="founder/complaint-detail" />
              <Stack.Screen name="success" options={{ headerShown: false }} />
              <Stack.Screen name="account" options={{ headerShown: false }} />
              <Stack.Screen name="join/[id]" options={{ headerShown: false }} />
              <Stack.Screen name="settings" options={{ headerShown: false }} />
              <Stack.Screen name="about" options={{ headerShown: false }} />
              <Stack.Screen name="help" options={{ headerShown: false }} />
              <Stack.Screen name="manual" options={{ headerShown: false }} />
              <Stack.Screen name="privacy" options={{ headerShown: false }} />
              <Stack.Screen name="terms" options={{ headerShown: false }} />
              <Stack.Screen name="delete-account" options={{ headerShown: false }} />
              <Stack.Screen name="notifications" options={{ headerShown: false }} />
              <Stack.Screen name="chat/index" />
              <Stack.Screen name="chat/[conversationId]" options={{ headerShown: false }} />
              <Stack.Screen name="calls" />
              <Stack.Screen name="call/[conversationId]" options={{ headerShown: false }} />
            </Stack>
            <ActiveCallBanner />
            <IncomingCallModal />
            {(() => {
              const showGlobalCallFeedback = Boolean(
                pendingCallFeedback?.callRequestId &&
                pendingCallFeedback?.callRole === 'FOUNDER_TO_VICTIM' &&
                !pathname.startsWith('/call/')
              );
              const feedbackMode = pendingCallFeedback?.isInitiator ? 'FOUNDER_TO_VICTIM' : 'VICTIM_ON_FOUNDER';
              return (
                <PostCallFeedbackModal
                  visible={showGlobalCallFeedback}
                  mode={feedbackMode}
                  otherName={pendingCallFeedback?.otherName}
                  complaintName={pendingCallFeedback?.complaintName}
                  loading={globalFeedbackSaving}
                  onClose={() => clearPendingCallFeedback()}
                  onSelectFeedback={async (choice) => {
                    const reqId = pendingCallFeedback?.callRequestId;
                    if (!reqId || !authToken) {
                      clearPendingCallFeedback();
                      return;
                    }
                    setGlobalFeedbackSaving(true);
                    try {
                      const body = feedbackMode === 'FOUNDER_TO_VICTIM'
                        ? { founderFeedback: choice }
                        : { victimReaction: choice };
                      await fetch(`${API_URL}/calls/${reqId}/feedback`, {
                        method: 'POST',
                        headers: {
                          'Content-Type': 'application/json',
                          Authorization: `Bearer ${authToken}`,
                        },
                        body: JSON.stringify(body),
                      });
                    } catch {
                    } finally {
                      setGlobalFeedbackSaving(false);
                      clearPendingCallFeedback();
                    }
                  }}
                />
              );
            })()}
          </>
        </View>
      </SafeAreaProvider>
    </NavigationThemeProvider>
  );
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || Platform.OS === 'web') {
      applyGlobalTypography();
    }
  }, [fontsLoaded]);

  return (
    <AuthProvider>
      <ThemeProvider>
        <CallProvider>
          <RootLayoutContent />
        </CallProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}
