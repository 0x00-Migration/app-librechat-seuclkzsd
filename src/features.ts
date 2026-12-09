// Routes of the features this app adds to LibreChat (see README, "新功能").
import type { IncomingMessage, ServerResponse } from 'node:http'

export interface FeatureCtx {
  lcPort(): number
  state(): string
}

/** Answers the request if it is one of the features' routes; false otherwise. */
export async function handleFeature(_req: IncomingMessage, _res: ServerResponse, _url: URL, _ctx: FeatureCtx): Promise<boolean> {
  return false
}
