import { User } from '../types';
import { supabase } from './supabase';
import { isAppleMobile, isStandaloneApp, registerPortalWorker } from './webApp';

const VAPID_PUBLIC_KEY: string | undefined = import.meta.env.VITE_VAPID_PUBLIC_KEY;

const applicationServerKey = (key: string) => {
    const padding = '='.repeat((4 - key.length % 4) % 4);
    const decoded = atob((key + padding).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(decoded, character => character.charCodeAt(0));
};

export const needsIOSHomeScreen = () => isAppleMobile() && !isStandaloneApp();

export const isPushNotificationSupported = () => Boolean(
    VAPID_PUBLIC_KEY && window.isSecureContext && !window.electronAPI && !needsIOSHomeScreen()
    && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
);

const getPushPermission = () => 'Notification' in window ? Notification.permission : 'unsupported';

const getDeviceSubscription = async () => {
    if (!('serviceWorker' in navigator)) return null;
    const registration = await navigator.serviceWorker.getRegistration('/');
    return (await registration?.pushManager?.getSubscription()) ?? null;
};

const getStoredSubscription = async (userId: User['id'], endpoint: string) => {
    const { data, error } = await supabase.from('push_subscriptions').select('disabled_at')
        .eq('user_id', userId).eq('endpoint', endpoint).maybeSingle();
    if (error) throw error;
    return data;
};

export const getPushSubscriptionStatus = async (userId?: User['id']) => {
    const supported = isPushNotificationSupported();
    const permission = getPushPermission();
    if (!supported || permission !== 'granted' || userId == null) return { supported, permission, subscribed: false };

    const subscription = await getDeviceSubscription();
    const stored = subscription ? await getStoredSubscription(userId, subscription.endpoint) : null;
    return { supported, permission, subscribed: Boolean(stored && !stored.disabled_at) };
};

export const enablePushNotifications = async (user: User) => {
    if (!VAPID_PUBLIC_KEY || !isPushNotificationSupported()) {
        throw new Error('إشعارات الخلفية غير متاحة في هذا المتصفح.');
    }

    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('لم يتم منح صلاحية الإشعارات.');

    const registration = await registerPortalWorker();
    if (!registration) throw new Error('تعذر تشغيل خدمة إشعارات الخلفية.');

    let existing = await registration.pushManager.getSubscription();
    if (existing && !await getStoredSubscription(user.id, existing.endpoint)) {
        // A browser subscription can outlive the account that created it.
        await existing.unsubscribe();
        existing = null;
    }

    const subscription = existing || await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(VAPID_PUBLIC_KEY)
    });
    const { endpoint, keys } = subscription.toJSON();
    if (!endpoint || !keys?.p256dh || !keys?.auth) {
        throw new Error('تعذر إنشاء اشتراك الإشعارات لهذا الجهاز.');
    }

    const { error } = await supabase.from('push_subscriptions').upsert({
        user_id: user.id,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        user_agent: navigator.userAgent,
        disabled_at: null,
        last_seen_at: new Date().toISOString()
    }, { onConflict: 'endpoint' });
    if (error) {
        if (!existing) await subscription.unsubscribe().catch(console.warn);
        throw error;
    }
};

export const disablePushNotifications = async () => {
    const subscription = await getDeviceSubscription();
    if (!subscription) return;
    const endpoint = subscription.endpoint;
    const [, { error }] = await Promise.all([
        subscription.unsubscribe(),
        supabase.from('push_subscriptions').update({ disabled_at: new Date().toISOString() }).eq('endpoint', endpoint)
    ]);
    if (error) throw error;
};
