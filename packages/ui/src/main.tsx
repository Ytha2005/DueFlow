import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { PopoverView } from './components/PopoverView';
import './styles.css';

const params = new URLSearchParams(window.location.search);
const isPopover =
  document.documentElement.dataset.dueflowView === 'popover' ||
  params.get('view') === 'popover' ||
  window.location.hash === '#/popover';

if (
  !isPopover &&
  'serviceWorker' in navigator &&
  window.location.protocol.startsWith('http') &&
  !window.dueflowDesktop
) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isPopover ? <PopoverView /> : <App />}</StrictMode>
);
