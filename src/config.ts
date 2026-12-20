export const config = {
  apiUrl: import.meta.env.VITE_API_URL ?? 'http://localhost:4000/api',
  deviceServiceUrl: import.meta.env.VITE_DEVICE_SERVICE_URL ?? 'http://localhost:4100',
  deviceWsUrl: import.meta.env.VITE_DEVICE_WS_URL ?? 'ws://localhost:4100/ws',
}
