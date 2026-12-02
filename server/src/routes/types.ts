import type { AiProviders } from "../ai.js";
import type { ServerConfig } from "../config.js";

export interface RouteDeps {
    config: ServerConfig;
    ai: AiProviders;
}
