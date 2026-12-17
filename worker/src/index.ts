import { API_PATHS } from "../../shared/src/contract";
import {
  handleLimitedCourseProfessors,
  handleLimitedRatings,
  RateLimits,
  type Env,
} from "./limits";
import { PRIVACY_PATH, privacyResponse } from "./privacy";
import { PAGE_CRON, watchRegistration } from "./registration";
import { armWarm, runWarm } from "./warm";

export type { Env };
export { RateLimits };

const worker = {
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    if (controller.cron !== PAGE_CRON) return;
    const nowMs = controller.scheduledTime || Date.now();
    try {
      const watched = await watchRegistration(env.RATINGS, nowMs, fetch);
      if (!watched.first) await armWarm(env.RATINGS, nowMs);
      await runWarm(env, nowMs);
    } catch {
      console.warn(JSON.stringify({ event: "registration_failed" }));
    }
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === API_PATHS.ratings) {
      return handleLimitedRatings(request, env);
    }
    if (
      request.method === "POST" &&
      url.pathname === API_PATHS.courseProfessors
    ) {
      return handleLimitedCourseProfessors(request, env);
    }
    if (request.method === "GET" && url.pathname === API_PATHS.version) {
      return Response.json({ cacheVersion: env.cacheVersion });
    }
    if (request.method === "GET" && url.pathname === PRIVACY_PATH) {
      return privacyResponse();
    }
    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;

export default worker;
