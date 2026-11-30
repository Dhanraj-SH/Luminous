import { config } from "../config";

export const ASPECT_RATIOS = [
    "3:1", "2:1", "21:9", "16:9", "4:3", "3:2", "1:1",
    "4:5", "3:4", "2:3", "9:16", "1:2", "1:3",
] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const VIDEO_RESOLUTIONS = ["360p", "540p", "720p", "1080p"] as const;
export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number];

export type LumaState = "queued" | "processing" | "completed" | "failed";

export interface LumaGeneration {
    id: string;
    state: LumaState;
    type: string;
    model: string;
    failure_code?: string;
    failure_reason?: string;
    output?: { type: string; url: string }[];
}

type ImageRef = { url: string } | { generation_id: string } | { file_id: string };

export class LumaError extends Error {
    constructor(message: string, public status: number, public body?: unknown) {
        super(message);
        this.name = "LumaError";
    }
}

async function lumaFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${config.luma.baseUrl}${path}`, {
        ...init,
        headers: {
            Authorization: `Bearer ${config.luma.apiKey}`,
            "Content-Type": "application/json",
            ...(init.headers ?? {}),
        },
    });
    const text = await res.text();
    let body: unknown;
    try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
    if (!res.ok) {
        throw new LumaError(`Luma API ${res.status} on ${path}`, res.status, body);
    }
    return body as T;
}

/** Generate a still image (used to build a start frame from avatar reference images). */
export function createImageGeneration(params: {
    prompt: string;
    aspectRatio: AspectRatio;
    referenceImageUrls?: string[]; // up to 9
    userId?: string;
}) {
    return lumaFetch<LumaGeneration>("/generations", {
        method: "POST",
        body: JSON.stringify({
            type: "image",
            model: config.luma.imageModel,
            prompt: params.prompt,
            aspect_ratio: params.aspectRatio,
            ...(params.referenceImageUrls?.length
                ? { image_ref: params.referenceImageUrls.slice(0, 9).map((url) => ({ url })) }
                : {}),
            ...(params.userId ? { user_id: params.userId } : {}),
        }),
    });
}

/** Generate a video with Ray 3.2 (text-to-video or image-to-video via keyframes). */
export function createVideoGeneration(params: {
    prompt: string;
    aspectRatio: AspectRatio;
    resolution: VideoResolution;
    durationSeconds: 5 | 10;
    startFrameUrl?: string;
    endFrameUrl?: string;
    userId?: string;
}) {
    // keyframes + keyframe_indexes is the Ray 3.2 surface that also supports 10s clips.
    // Frame grid is duration x 24fps, so the last frame of a 5s clip is index 120.
    const keyframes: ImageRef[] = [];
    const keyframe_indexes: number[] = [];
    if (params.startFrameUrl) {
        keyframes.push({ url: params.startFrameUrl });
        keyframe_indexes.push(0);
    }
    if (params.endFrameUrl) {
        keyframes.push({ url: params.endFrameUrl });
        keyframe_indexes.push(params.durationSeconds * 24);
    }

    return lumaFetch<LumaGeneration>("/generations", {
        method: "POST",
        body: JSON.stringify({
            type: "video",
            model: "ray-3.2",
            prompt: params.prompt,
            aspect_ratio: params.aspectRatio,
            video: {
                resolution: params.resolution,
                duration: `${params.durationSeconds}s`,
                ...(keyframes.length ? { keyframes, keyframe_indexes } : {}),
            },
            ...(params.userId ? { user_id: params.userId } : {}),
        }),
    });
}

export function getGeneration(id: string) {
    return lumaFetch<LumaGeneration>(`/generations/${id}`);
}

/** Pick the supported aspect ratio closest to width:height. */
export function closestAspectRatio(width: number, height: number): AspectRatio {
    const target = Math.log(width / height);
    let best: AspectRatio = "16:9";
    let bestDiff = Infinity;
    for (const ar of ASPECT_RATIOS) {
        const [w, h] = ar.split(":").map(Number) as [number, number];
        const diff = Math.abs(Math.log(w / h) - target);
        if (diff < bestDiff) { bestDiff = diff; best = ar; }
    }
    return best;
}

/** Map requested pixel size to a Ray 3.2 resolution tier based on the short side. */
export function resolutionFor(width: number, height: number): VideoResolution {
    const short = Math.min(width, height);
    if (short <= 360) return "360p";
    if (short <= 540) return "540p";
    if (short <= 720) return "720p";
    return "1080p";
}
