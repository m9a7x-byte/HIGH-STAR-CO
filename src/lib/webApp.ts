export const isAppleMobile = () =>
    /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export const isStandaloneApp = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const registerPortalWorker = async () => {
    if (!window.isSecureContext || window.electronAPI || !('serviceWorker' in navigator)) return undefined;
    await navigator.serviceWorker.register('/push-sw.js', { scope: '/', updateViaCache: 'none' });
    return navigator.serviceWorker.ready;
};
