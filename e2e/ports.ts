// Where the end-to-end tests find the app and the account server. Several copies of the
// repository can be tested on one computer at once by giving each its own ports.
export const APP_PORT = Number(process.env.APP_PORT ?? 4173);
export const ACCOUNTS_PORT = Number(process.env.ACCOUNTS_PORT ?? 8799);
export const APP = `http://localhost:${APP_PORT}`;
export const ACCOUNTS = `http://localhost:${ACCOUNTS_PORT}`;
/** With ports of its own, a run must test its own build and never a server it finds running. */
export const REUSE = !process.env.CI && !process.env.APP_PORT && !process.env.ACCOUNTS_PORT;
