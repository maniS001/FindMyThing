import { AppState, Platform } from 'react-native';

class ActiveChatTracker {
    private conversationId: string | null = null;
    private otherUserId: string | null = null;
    private appForeground = true;

    setActiveChat(conversationId: string | null, otherUserId?: string | null) {
        this.conversationId = conversationId || null;
        this.otherUserId = otherUserId || null;
    }

    setAppForeground(isForeground: boolean) {
        this.appForeground = isForeground;
    }

    isCurrentlyViewingChat(conversationId?: string | null, senderId?: string | null): boolean {
        const isVisible =
            Platform.OS === 'web'
                ? typeof document === 'undefined' || document.visibilityState === 'visible'
                : this.appForeground && AppState.currentState === 'active';

        if (!isVisible || !this.conversationId) return false;
        if (conversationId && this.conversationId === conversationId) return true;
        if (this.otherUserId && senderId && this.otherUserId === senderId) return true;
        return false;
    }

    getActiveChat() {
        return {
            conversationId: this.conversationId,
            otherUserId: this.otherUserId,
        };
    }
}

export const activeChatTracker = new ActiveChatTracker();
export default activeChatTracker;
