// The background's server client: reads the session token through ServerAuth.

import { createServerClient } from "../config/serverClient.js";
import { ServerAuth } from "./serverAuth.js";

export const ServerApi = createServerClient({
    getToken: async () => (await ServerAuth.getSession())?.sessionToken ?? null,
    onRejected: ServerAuth.clearSessionIfToken,
});
