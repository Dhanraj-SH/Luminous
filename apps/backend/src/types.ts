import z from 'zod';

const dimension = z.number().int().min(256).max(4096);

export const Schemas = {
    NewUser: z.object({
        username: z.string().min(3).max(20).trim(),
        password: z.string().min(6).max(20)
    }),

    Login: z.object({
        username: z.string().min(3).max(20).trim(),
        password: z.string().min(6).max(20)
    }),

    NewAvatar: z.object({
        name: z.string().min(3).max(20).trim(),
        images: z.array(z.string().trim().url()).min(1).max(9)
    }),

    NewVideo: z.object({
        prompt: z.string().trim().min(3).max(5000),
        // Avatars whose images guide the generated start frame (max 9 reference images total)
        avatarIds: z.array(z.string().uuid()).max(9).default([]),
        // Optional explicit frames. If startFrame is given, no avatar frame is generated.
        startFrame: z.string().trim().url().optional(),
        endFrame: z.string().trim().url().optional(),
        duration: z.union([z.literal(5), z.literal(10)]).default(5),
        width: dimension.default(1280),
        height: dimension.default(720),
    }),
};
