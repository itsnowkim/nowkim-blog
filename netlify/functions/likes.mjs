import { createHmac, randomUUID } from "node:crypto";

const VISITOR_COOKIE = "nowkim_vid";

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

async function redisPipeline(url, token, commands) {
    const response = await fetch(`${url}/pipeline`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify(commands),
    });

    if (!response.ok) {
        throw new Error(`Redis error: ${response.status}`);
    }

    return response.json();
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
        if (request.method !== "GET" && request.method !== "POST") {
            return json({ error: "Method not allowed" }, 405);
        }

        const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
        const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
        const hmacSecret = process.env.LIKE_HMAC_SECRET;

        if (!redisUrl || !redisToken || !hmacSecret) {
            return json({ error: "Server configuration error" }, 500);
        }

        const url = new URL(request.url);
        const post = url.searchParams.get("post");

        if (!post || !/^[a-zA-Z0-9_-]{1,128}$/.test(post)) {
            return json({ error: "Invalid post key" }, 400);
        }

        const visitor = getVisitor(request);
        const hash = visitorHash(visitor.id, hmacSecret);

        const likesKey = `likes:${post}`;
        const likedKey = `liked:${post}:${hash}`;

        const headers = visitor.isNew
            ? { "Set-Cookie": cookieHeader(visitor.id) }
            : {};

        // 현재 상태 조회
        if (request.method === "GET") {
            const result = await redisPipeline(redisUrl, redisToken, [
                ["GET", likesKey],
                ["EXISTS", likedKey],
            ]);

            return json(
                {
                    post,
                    likes: Number(result[0]?.result ?? 0),
                    liked: Number(result[1]?.result ?? 0) === 1,
                },
                200,
                headers
            );
        }

        // 좋아요 toggle을 atomic하게 처리
        const script = `
      local liked = redis.call("EXISTS", KEYS[2])

      if liked == 1 then
        redis.call("DEL", KEYS[2])

        local current = tonumber(redis.call("GET", KEYS[1]) or "0")

        if current > 0 then
          current = redis.call("DECR", KEYS[1])
        else
          current = 0
          redis.call("SET", KEYS[1], 0)
        end

        return {current, 0}
      else
        redis.call("SET", KEYS[2], "1")
        local current = redis.call("INCR", KEYS[1])

        return {current, 1}
      end
    `;

        const result = await redisCommand(redisUrl, redisToken, [
            "EVAL",
            script,
            2,
            likesKey,
            likedKey,
        ]);

        return json(
            {
                post,
                likes: Number(result.result?.[0] ?? 0),
                liked: Number(result.result?.[1] ?? 0) === 1,
            },
            200,
            headers
        );
    } catch (error) {
        console.error("Likes API error:", error);

        return json({ error: "Internal server error" }, 500);
    }
};