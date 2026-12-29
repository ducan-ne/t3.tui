/** `components/ui/toast` for differential tests: web's toasts are recorded nowhere, they only must not throw. */
export const toastManager = { add: () => "toast", close: () => {}, update: () => {} };
export const stackedThreadToast = <T>(toast: T): T => toast;
