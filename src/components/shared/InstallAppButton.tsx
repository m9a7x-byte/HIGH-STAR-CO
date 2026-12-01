import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isAppleMobile, isStandaloneApp } from '../../lib/webApp';

interface InstallPrompt extends Event {
    prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let installPrompt: InstallPrompt | undefined;

window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event as InstallPrompt;
});
window.addEventListener('appinstalled', () => {
    installPrompt = undefined;
});

export const InstallAppButton = ({ className = '' }: { className?: string }) => {
    const { t } = useTranslation();
    const [installed, setInstalled] = useState(isStandaloneApp);
    const [showInstructions, setShowInstructions] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const display = window.matchMedia('(display-mode: standalone)');
        const update = () => setInstalled(isStandaloneApp());
        const markInstalled = () => setInstalled(true);
        display.addEventListener('change', update);
        window.addEventListener('appinstalled', markInstalled);
        return () => {
            display.removeEventListener('change', update);
            window.removeEventListener('appinstalled', markInstalled);
        };
    }, []);

    if (installed || window.electronAPI) return null;

    const install = async () => {
        if (!installPrompt) {
            setShowInstructions(!showInstructions);
            return;
        }

        const prompt = installPrompt;
        installPrompt = undefined;
        setBusy(true);
        try {
            const { outcome } = await prompt.prompt();
            setInstalled(outcome === 'accepted');
        } catch {
            setShowInstructions(true);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className={className}>
            <button type="button" onClick={install} disabled={busy} aria-expanded={showInstructions}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-gray-200 px-3 text-sm font-bold text-[#0e3c63] hover:bg-blue-50">
                <Download size={17} aria-hidden="true" /> {t('web_app.install')}
            </button>
            {showInstructions && <p role="status" className="mt-2 text-sm leading-relaxed text-slate-700">
                {t(isAppleMobile() ? 'web_app.install_ios' : 'web_app.install_browser')}
            </p>}
        </div>
    );
};
