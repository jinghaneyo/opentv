import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'open-design-ui/fonts.css';
import 'open-design-ui/styles.css';
import './styles/tokens.css';
import './styles/global.css';
import './styles/toast.css';
import './components/chrome/login-notice.css';
import './components/billing/billing.css';
import { App } from './App';
import { ConnectionStatus, useServiceOffline } from './components/chrome/ConnectionStatus';
import { initializeStore, useAppStore } from './store/useAppStore';
import { localPreferences } from './store/preferences';
import { koActive, rememberKorean } from './i18n/ko-text';
import { installVitePreloadErrorHandler } from './utils/lazyWithRetry';
import { installGlobalClientDiagnostics } from './diagnostics/clientDiagnostics';

installVitePreloadErrorHandler();
installGlobalClientDiagnostics();
initializeStore(localPreferences());

// 한국어 번역표는 페이지를 열 때 정해지므로, 언어가 바뀌면 저장을 마치고 새로고침한다.
let switchingLanguage = false;
function followLanguage() {
  const { locale, canvasSaves } = useAppStore.getState();
  const korean = locale === 'ko-KR';
  if (switchingLanguage || korean === koActive || !rememberKorean(korean)) return;
  switchingLanguage = true;
  void canvasSaves.flushAll().finally(() => window.location.reload());
}
followLanguage();
useAppStore.subscribe(followLanguage);

window.addEventListener('opentv:service-offline', () => {
  useServiceOffline.setState(true);
});
window.addEventListener('opentv:service-recovered', () => {
  useServiceOffline.setState(false);
  void useAppStore.getState().refreshMcpConfig('recovered');
  const { locale, pushToast } = useAppStore.getState();
  pushToast(locale === 'zh-CN' ? '本地服务已恢复' : 'Local service restored');
});

// 곧 새로고침할 페이지는 그리지 않는다. 그리는 동안 저장된 값이 다음 언어 판정을 바꿀 수 있다.
if (!switchingLanguage) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
      <ConnectionStatus />
    </StrictMode>,
  );
}
