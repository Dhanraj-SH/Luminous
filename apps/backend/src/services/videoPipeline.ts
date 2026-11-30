import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { prisma } from "../db";
import { config } from "../config";
import {
    closestAspectRatio,
    createImageGeneration,
    createVideoGeneration,
    getGeneration,
    resolutionFor,
    LumaError,
} from "../lib/luma";

/**
 * Two-stage pipeline per AvatarVideo:
 *
 *   1. (only if avatars are referenced and no startFrame was supplied)
 *      Luma image generation using the avatar images as image_ref -> start frame
 *   2. Luma Ray 3.2 video generation (text-to-video, or image-to-video with start/end frame)
 *
 * `advanceVideo` is idempotent: call it any time and it moves the job one step
 * forward based on what is stored in the DB. It is driven by the background
 * worker and also lazily by GET /video/:id.
 */

const inFlight = new Set<string>();

async function fail(id: string, reason: string) {
    await prisma.avatarVideo.update({
        where: { id },
        data: { status: "Error", failureReason: reason.slice(0, 1000) },
    });
}

function describeError(err: unknown): string {
    if (err instanceof LumaError) {
        return `${err.message}: ${typeof err.body === "string" ? err.body : JSON.stringify(err.body)}`;
    }
    return err instanceof Error ? err.message : String(err);
}

async function saveVideoLocally(id: string, url: string): Promise<string> {
    // Luma's presigned URLs expire after 1 hour, so persist the MP4 ourselves.
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to download video (${res.status})`);
    const dir = path.resolve(config.storageDir, "videos");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${id}.mp4`), Buffer.from(await res.arrayBuffer()));
    return `${config.publicBaseUrl}/media/videos/${id}.mp4`;
}

export async function advanceVideo(id: string): Promise<void> {
    if (inFlight.has(id)) return;
    inFlight.add(id);
    try {
        const video = await prisma.avatarVideo.findUnique({
            where: { id },
            include: { avatarVideoRef: { include: { avatar: { include: { avatarImages: true } } } } },
        });
        if (!video || video.status !== "Pending") return;

        const aspectRatio = closestAspectRatio(video.width, video.height);
        const resolution = resolutionFor(video.width, video.height);
        const duration = video.duration === 10 ? 10 : 5;

        const startVideo = async (startFrameUrl?: string) => {
            const gen = await createVideoGeneration({
                prompt: video.prompt,
                aspectRatio,
                resolution,
                durationSeconds: duration,
                startFrameUrl,
                endFrameUrl: video.endFrame ?? undefined,
                userId: video.userId,
            });
            await prisma.avatarVideo.update({ where: { id }, data: { lumaVideoId: gen.id } });
        };

        // ---- Stage 2 in flight: poll the video generation
        if (video.lumaVideoId) {
            const gen = await getGeneration(video.lumaVideoId);
            if (gen.state === "completed") {
                const url = gen.output?.find((o) => o.type === "video")?.url ?? gen.output?.[0]?.url;
                if (!url) return fail(id, "Luma completed but returned no output");
                const stored = await saveVideoLocally(id, url);
                await prisma.avatarVideo.update({
                    where: { id },
                    data: { status: "Done", videoUrl: stored },
                });
            } else if (gen.state === "failed") {
                await fail(id, gen.failure_reason ?? gen.failure_code ?? "Luma generation failed");
            }
            return;
        }

        // ---- Stage 1 in flight: poll the start-frame image generation
        if (video.lumaImageId) {
            const gen = await getGeneration(video.lumaImageId);
            if (gen.state === "completed") {
                const frame = gen.output?.[0]?.url;
                if (!frame) return fail(id, "Luma image completed but returned no output");
                await prisma.avatarVideo.update({ where: { id }, data: { generatedFrame: frame } });
                await startVideo(frame);
            } else if (gen.state === "failed") {
                await fail(id, gen.failure_reason ?? gen.failure_code ?? "Start-frame generation failed");
            }
            return;
        }

        // ---- Nothing submitted yet
        const referenceImages = video.avatarVideoRef
            .flatMap((r) => r.avatar.avatarImages.map((i) => i.url))
            .slice(0, 9);

        if (!video.startFrame && referenceImages.length > 0) {
            const gen = await createImageGeneration({
                prompt: video.prompt,
                aspectRatio,
                referenceImageUrls: referenceImages,
                userId: video.userId,
            });
            await prisma.avatarVideo.update({ where: { id }, data: { lumaImageId: gen.id } });
        } else {
            await startVideo(video.startFrame ?? undefined);
        }
    } catch (err) {
        console.error(`[pipeline] video ${id}:`, err);
        // Transient problems (network, 429, 5xx) are retried on the next tick; others are fatal.
        const transient =
            !(err instanceof LumaError) || err.status === 429 || err.status >= 500;
        if (!transient) await fail(id, describeError(err));
    } finally {
        inFlight.delete(id);
    }
}

let timer: ReturnType<typeof setInterval> | undefined;
let running = false;

export function startVideoWorker() {
    if (timer) return;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            const pending = await prisma.avatarVideo.findMany({
                where: { status: "Pending" },
                select: { id: true },
                orderBy: { createdAt: "asc" },
                take: 50,
            });
            await Promise.all(pending.map((v) => advanceVideo(v.id)));
        } catch (err) {
            console.error("[worker] tick failed:", err);
        } finally {
            running = false;
        }
    };
    timer = setInterval(tick, config.pollIntervalMs);
    void tick(); // resume anything left Pending before a restart
}
