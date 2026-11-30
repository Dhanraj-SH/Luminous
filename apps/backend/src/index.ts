import "dotenv/config";
import path from "node:path";
import express from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";

import { prisma } from "./db";
import { config } from "./config";
import { Schemas } from "./types";
import { requireAuth } from "./middleware/auth";
import { advanceVideo, startVideoWorker } from "./services/videoPipeline";
import { ASPECT_RATIOS, VIDEO_RESOLUTIONS } from "./lib/luma";

const app = express();
app.use(express.json());
app.use("/media", express.static(path.resolve(config.storageDir)));

app.post("/api/v1/signup", async (req, res) =>{
    const response = Schemas.NewUser.safeParse(req.body);
    if(!response.success){
        return res.status(400).json({
            error: response.error.issues
        });
    }

    const {username, password} = response.data;

    try{
        const userExists = await prisma.user.findUnique({
            where:{
                username:username
            }
        });
        if(userExists){
            return res.status(409).json({
                message:"Username already taken"
            });
        }
    
        const newUser = await prisma.user.create({
            data:{
                username: username,
                password: await bcrypt.hash(password,10)
            }
        });
    
        return res.status(201).json({
            message: "New user created" + newUser.id
        });
    } catch(error) {
        console.error(error);

        return res.status(500).json({
            message: "Internal server error"
        });
    }
});

app.post("/api/v1/signin", async (req, res) =>{
    const response =  Schemas.Login.safeParse(req.body);
    if(!response.success){
        return res.status(400).json({
            error: response.error.issues
        });
    }
    const {username, password} = response.data;
    try{
        const userExists = await prisma.user.findUnique({
            where:{
                username: username
            }
        });
        if(!userExists){
            return res.status(403).json({
                message: "Invalid credentials"
            });
        }

        const checkPassword = await bcrypt.compare(password, userExists.password);
        if(!checkPassword){
            return res.status(403).json({
                message: "Invalid credentials"
            })
        }
        const token = jwt.sign({
            userId: userExists.id
        }, config.jwtSecret);

        return res.status(200).json({
            token: token
        });
    } catch(error) {
        console.error(error);

        return res.status(500).json({
            message: "Internal Server Error"
        });
    }
});

const serializeVideo = (v: {
    id: string; prompt: string; startFrame: string | null; endFrame: string | null;
    generatedFrame: string | null; duration: number; width: number; height: number;
    status: string; videoUrl: string | null; failureReason: string | null;
    createdAt: Date; updatedAt: Date; avatarVideoRef?: { avatarId: string }[];
}) => ({
    id: v.id,
    prompt: v.prompt,
    status: v.status,
    videoUrl: v.videoUrl,
    failureReason: v.failureReason,
    startFrame: v.startFrame ?? v.generatedFrame,
    endFrame: v.endFrame,
    duration: v.duration,
    width: v.width,
    height: v.height,
    avatarIds: v.avatarVideoRef?.map((r) => r.avatarId) ?? [],
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
});

// ---------- Avatars ----------

app.post("/api/v1/avatar", requireAuth, async (req, res) => {
    const parsed = Schemas.NewAvatar.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });

    try {
        const avatar = await prisma.avatar.create({
            data: {
                userId: req.userId!,
                name: parsed.data.name,
                avatarImages: {
                    create: parsed.data.images.map((url) => ({ url, type: "User" as const })),
                },
            },
            include: { avatarImages: true },
        });
        return res.status(201).json({ avatar });
    } catch (error) {
        console.error(error);
        return res.status(500).json({ message: "Internal server error" });
    }
});

app.get("/api/v1/avatars", requireAuth, async (req, res) => {
    const avatars = await prisma.avatar.findMany({
        where: { userId: req.userId! },
        include: { avatarImages: true },
        orderBy: { createdAt: "desc" },
    });
    return res.json({ avatars });
});

app.get("/api/v1/avatar/:avatarId", requireAuth, async (req, res) => {
    const avatar = await prisma.avatar.findFirst({
        where: { id: String(req.params.avatarId), userId: req.userId! },
        include: { avatarImages: true },
    });
    if (!avatar) return res.status(404).json({ message: "Avatar not found" });
    return res.json({ avatar });
});

// ---------- Videos (Luma) ----------

app.post("/api/v1/video", requireAuth, async (req, res) => {
    const parsed = Schemas.NewVideo.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues });
    const { prompt, avatarIds, startFrame, endFrame, duration, width, height } = parsed.data;

    try {
        const uniqueIds = [...new Set(avatarIds)];
        if (uniqueIds.length) {
            const owned = await prisma.avatar.count({
                where: { id: { in: uniqueIds }, userId: req.userId! },
            });
            if (owned !== uniqueIds.length) {
                return res.status(404).json({ message: "One or more avatars were not found" });
            }
        }

        const video = await prisma.avatarVideo.create({
            data: {
                userId: req.userId!,
                prompt,
                startFrame,
                endFrame,
                duration,
                width,
                height,
                avatarVideoRef: { create: uniqueIds.map((avatarId) => ({ avatarId })) },
            },
            include: { avatarVideoRef: true },
        });

        // Kick off immediately; the background worker keeps it moving after that.
        void advanceVideo(video.id);

        return res.status(202).json({ video: serializeVideo(video) });
    } catch (error) {
        console.error(error);
        return res.status(500).json({ message: "Internal server error" });
    }
});

app.get("/api/v1/video/:videoId", requireAuth, async (req, res) => {
    try {
        const where = { id: String(req.params.videoId), userId: req.userId! };
        let video = await prisma.avatarVideo.findFirst({ where, include: { avatarVideoRef: true } });
        if (!video) return res.status(404).json({ message: "Video not found" });

        if (video.status === "Pending") {
            await advanceVideo(video.id);
            video = (await prisma.avatarVideo.findFirst({ where, include: { avatarVideoRef: true } }))!;
        }
        return res.json({ video: serializeVideo(video) });
    } catch (error) {
        console.error(error);
        return res.status(500).json({ message: "Internal server error" });
    }
});

app.get("/api/v1/videos", requireAuth, async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const videos = await prisma.avatarVideo.findMany({
        where: { userId: req.userId! },
        include: { avatarVideoRef: true },
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
    });
    return res.json({ videos: videos.map(serializeVideo), limit, offset });
});

// ---------- Misc ----------

app.get("/api/v1/me", requireAuth, async (req, res) => {
    const user = await prisma.user.findUnique({
        where: { id: req.userId! },
        select: {
            id: true,
            username: true,
            createdAt: true,
            _count: { select: { avatars: true, avatarVideos: true } },
        },
    });
    if (!user) return res.status(404).json({ message: "User not found" });
    return res.json({ user });
});

app.get("/api/v1/models", (_req, res) => {
    res.json({
        models: [
            {
                id: "ray-3.2",
                provider: "luma",
                type: "video",
                durations: [5, 10],
                resolutions: VIDEO_RESOLUTIONS,
                aspectRatios: ASPECT_RATIOS,
                supports: { startFrame: true, endFrame: true, avatarReferences: true },
            },
            { id: config.luma.imageModel, provider: "luma", type: "image", maxReferenceImages: 9 },
        ],
    });
});

app.listen(config.port, () => {
    console.log(`Backend listening on :${config.port}`);
    startVideoWorker();
});
