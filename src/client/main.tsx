import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ToastContainer } from './components/ToastContainer';
import { ApiRequestError } from './lib/api';
import { toast } from './lib/toast';
import './styles.css';

// Bắt mọi lỗi bất đồng bộ hoặc lỗi runtime chưa được catch để báo lên Toast góc phải màn hình
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  if (reason instanceof ApiRequestError && reason.alreadyToasted) {
    return;
  }
  const msg =
    reason instanceof Error
      ? reason.message
      : typeof reason === 'string'
        ? reason
        : 'Đã xảy ra lỗi xử lý bất đồng bộ ngoài ý muốn.';
  toast.error('Lỗi hệ thống chưa xử lý', {
    description: msg,
    hint: 'Vui lòng kiểm tra lại thao tác vừa thực hiện hoặc tải lại trang.',
  });
});

window.addEventListener('error', (event) => {
  if (event.error instanceof ApiRequestError && event.error.alreadyToasted) {
    return;
  }
  if (event.message && !/ResizeObserver loop/i.test(event.message)) {
    toast.error('Lỗi thực thi giao diện', {
      description: event.message,
    });
  }
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <ToastContainer />
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
