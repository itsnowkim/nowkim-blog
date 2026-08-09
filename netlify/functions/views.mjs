import { createHmac, randomUUID } from "node:crypto";

const VISITOR_COOKIE = "nowkim_vid";
const DEFAULT_VIEW_SESSION_TTL = 60 * 60 * 8;

function json(data, status = 200, extraHeaders = {}) {
    return Response.json(data, {
        status,
        headers: {
            "Cache-Control": "no-store",
            ...extraHeaders,
        },
    });
}

function getVisitor(request) {
    const cookie = request.headers.get("cookie") ?? "";

    const match = cookie.match(
        new RegExp(`(?:^|;\\s*)${VISITOR_COOKIE}=([^;]+)`)
    );

    if (match) {
        return {
            id: decodeURIComponent(match[1]),
            isNew: false,
        };
    }

    return {
        id: randomUUID(),
        isNew: true,
    };
}

function visitorHash(visitorId, secret) {
    return createHmac("sha256", secret)
        .update(visitorId)
        .digest("hex");
}

function cookieHeader(visitorId) {
    return [
        `${VISITOR_COOKIE}=${encodeURIComponent(visitorId)}`,
        "Path=/",
        "Max-Age=31536000",
        "HttpOnly",
        "Secure",
        "SameSite=Lax",
    ].join("; ");
}

function parseIncrement(value) {
    return value === "1" || value === "true";
}

function getViewSessionTtl() {
    const ttl = Number.parseInt(
        process.env.VIEW_SESSION_TTL_SECONDS ?? `${DEFAULT_VIEW_SESSION_TTL}`,
        10
    );

    if (!Number.isFinite(ttl) || ttl < 60) {
        return DEFAULT_VIEW_SESSION_TTL;
    }

    return ttl;
}

async function redisCommand(url, token, command) {
    const response = await fetch(url, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(command),
    });

    if (!response.ok) {
        throw new Error(`Redis error: ${response.status}`);
    }

    return response.json();
}

export default async (request) => {
    try {
        if (request.method !== "GET") {
            return json({ error: "Method not allowed" }, 405);
        }

        const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
        const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

        if (!redisUrl || !redisToken) {
            return json({ error: "Server configuration error" }, 500);
        }

        const url = new URL(request.url);
        const post = url.searchParams.get("post");
        const increment = parseIncrement(url.searchParams.get("increment"));

        if (!post || !/^[a-zA-Z0-9_-]{1,128}$/.test(post)) {
            return json({ error: "Invalid post key" }, 400);
        }

        const viewsKey = `views:${post}`;

        if (!increment) {
            const result = await redisCommand(redisUrl, redisToken, ["GET", viewsKey]);

            return json({
                post,
                views: Number(result.result ?? 0),
                incremented: false,
            });
        }

        const hmacSecret =
            process.env.VIEW_HMAC_SECRET || process.env.LIKE_HMAC_SECRET;

        if (!hmacSecret) {
            return json({ error: "Server configuration error" }, 500);
        }

        const visitor = getVisitor(request);
        const hash = visitorHash(visitor.id, hmacSecret);
        const viewedKey = `viewed:${post}:${hash}`;
        const headers = visitor.isNew
            ? { "Set-Cookie": cookieHeader(visitor.id) }
            : {};
        const ttl = getViewSessionTtl();

        const script = `
      local alreadyViewed = redis.call("EXISTS", KEYS[2])

      if alreadyViewed == 1 then
        local current = tonumber(redis.call("GET", KEYS[1]) or "0")
        return {current, 0}
      end

      redis.call("SET", KEYS[2], "1", "EX", ARGV[1])
      local current = redis.call("INCR", KEYS[1])

      return {current, 1}
    `;

        const result = await redisCommand(redisUrl, redisToken, [
            "EVAL",
            script,
            2,
            viewsKey,
            viewedKey,
            ttl.toString(),
        ]);

        return json(
            {
                post,
                views: Number(result.result?.[0] ?? 0),
                incremented: Number(result.result?.[1] ?? 0) === 1,
            },
            200,
            headers
        );
    } catch (error) {
        console.error("Views API error:", error);

        return json({ error: "Internal server error" }, 500);
    }
};
